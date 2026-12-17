import { useState } from "react";
import { act, renderHook } from "@testing-library/react";
import { useAskMeetingPicker } from "../useAskMeetingPicker";
import type { AskContextMeeting } from "../AskStartingState";
const mockStart = jest.fn();
const mockSearch = jest.fn();
const mockSelection = jest.fn();
jest.mock("../../../services/trpc", () => ({
  trpc: {
    ask: {
      startingContext: { useQuery: (...args: unknown[]) => mockStart(...args) },
      searchMeetings: { useQuery: (...args: unknown[]) => mockSearch(...args) },
      contextAccess: {
        useQuery: (...args: unknown[]) => mockSelection(...args),
      },
    },
  },
}));
const meeting = {
  id: "key",
  title: "Synthetic planning",
  timestamp: "2026-11-16T14:00:00Z",
};
const ready = {
  isFetchedAfterMount: true,
  isFetching: false,
  isPending: false,
  isError: false,
  error: null,
  refetch: jest.fn(),
};
const failure = {
  ...ready,
  isError: true,
  error: new Error("Permission denied"),
};
const starting = { meetings: [meeting], coverage: { status: "ready" } };
const search = {
  hits: [
    {
      meeting: { id: meeting.id },
      title: meeting.title,
      startedAt: meeting.timestamp,
    },
  ],
  nextCursor: "page",
  coverage: { status: "ready" },
};
const mockNotice = jest.fn();
function usePicker(query: string) {
  const [contextMeetings, setContextMeetings] = useState<AskContextMeeting[]>(
    [],
  );
  const props = useAskMeetingPicker({
    selectedGuildId: "guild",
    askAccessAllowed: true,
    searchEnabled: true,
    startingVisible: true,
    settingsReady: true,
    messageCount: 0,
    meetingQuery: query,
    debouncedMeetingQuery: query,
    contextMeetings,
    setMeetingQuery: jest.fn(),
    setMeetingCursor: jest.fn(),
    setContextMeetings,
    setDraft: jest.fn(),
    inputRef: { current: null },
    pickerOpen: true,
    onContextRemoved: mockNotice,
  });
  return { ...props, contextMeetings };
}
beforeEach(() => {
  jest.clearAllMocks();
  mockStart.mockReturnValue({ ...ready, data: starting });
  mockSearch.mockReturnValue({ ...ready, data: search });
  mockSelection.mockReturnValue({ ...ready, data: [meeting.id] });
});
test.each(["", "plan"])(
  "no cached cards on remount, in flight, or after failed refresh for %j",
  (query) => {
    const mock = query ? mockSearch : mockStart;
    const data = query ? search : starting;
    mock.mockReturnValue({ ...ready, isFetchedAfterMount: false, data });
    const view = renderHook(() => usePicker(query));
    expect(view.result.current.pickerProps.meetings).toEqual([]);
    expect(mock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        refetchOnMount: "always",
        staleTime: 0,
        retry: false,
        gcTime: 0,
      }),
    );
    mock.mockReturnValue({ ...ready, data });
    view.rerender();
    expect(view.result.current.pickerProps.meetings).toEqual([meeting]);
    mock.mockReturnValue({ ...ready, isFetching: true, data });
    view.rerender();
    expect(view.result.current.pickerProps.meetings).toEqual([]);
    mock.mockReturnValue({ ...failure, data });
    view.rerender();
    expect(view.result.current.pickerProps).toMatchObject({
      meetings: [],
      failed: true,
    });
    expect(view.result.current.pickerProps.onLoadMore).toBeUndefined();
  },
);
test.each(["revoked", "error"])(
  "keeps verified context across queries and drops an unverified selection on %s",
  (reason) => {
    const view = renderHook((query: string) => usePicker(query), {
      initialProps: "",
    });
    act(() => view.result.current.pickerProps.onSelect(meeting));
    expect(view.result.current.verifiedContext).toEqual([meeting]);
    mockSearch.mockReturnValue({ ...ready, data: { ...search, hits: [] } });
    view.rerender("different");
    expect(view.result.current.verifiedContext).toEqual([meeting]);
    mockSelection.mockReturnValue({
      ...ready,
      isFetching: true,
      data: [meeting.id],
    });
    view.rerender("different");
    expect(view.result.current.verifiedContext).toEqual([]);
    expect(view.result.current.checkingContext).toBe(true);
    mockSelection.mockReturnValue(
      reason === "error"
        ? { ...failure, data: [meeting.id] }
        : { ...ready, data: [] },
    );
    view.rerender("different");
    expect(view.result.current.contextMeetings).toEqual([]);
    expect(view.result.current.verifiedContext).toEqual([]);
    expect(mockNotice).toHaveBeenCalled();
  },
);
