import {
  QueryClient,
  QueryClientProvider,
  skipToken,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { meetingBrowseSearchSchema } from "../../utils/meetingBrowseSearch";
import { useMeetingBrowse } from "./useMeetingBrowse";
import {
  MeetingBrowseProvider,
  useMeetingBrowseContext,
} from "../../contexts/MeetingBrowseContext";
const mockFetch = jest.fn();
let mockGuilds = [
  { id: "guild", name: "Current server", canManage: false },
  { id: "other", name: "Other server", canManage: false },
];
jest.mock("../../contexts/GuildContext", () => ({
  useGuildContext: () => ({ guilds: mockGuilds }),
}));
jest.mock("../../contexts/AuthContext", () => ({
  useAuth: () => ({ protectedQueriesReady: true }),
}));
jest.mock("../../services/trpc", () => ({
  trpc: {
    useUtils: () => {
      const client = useQueryClient();
      return { meetings: { myList: { reset: () => client.resetQueries() } } };
    },
    meetings: {
      myList: {
        useQuery: (
          input: Record<string, unknown> | typeof skipToken,
          options: object,
        ) =>
          useQuery({
            queryKey: ["page", input],
            queryFn: input === skipToken ? skipToken : () => mockFetch(input),
            ...options,
          }),
        useInfiniteQuery: (input: Record<string, unknown>, options: object) =>
          useInfiniteQuery({
            queryKey: [input],
            queryFn: ({ pageParam }) =>
              mockFetch({ ...input, cursor: pageParam }),
            initialPageParam: undefined,
            getNextPageParam: () => undefined,
            ...options,
          }),
      },
    },
  },
}));
const emptyBrowsePage = () => ({
  meetings: [],
  hasMore: false,
  discoveryComplete: true,
});

function createBrowseHarness() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

test("source changes exclude a delayed previous-source response and use explicit defaults", async () => {
  let finishOld: (value: unknown) => void = () => {};
  mockFetch
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOld = resolve;
        }),
    )
    .mockResolvedValue({
      meetings: [],
      hasMore: false,
      discoveryComplete: true,
    });
  const { client, wrapper } = createBrowseHarness();
  const { result, rerender } = renderHook(
    ({ search }) => useMeetingBrowse(search),
    { wrapper, initialProps: { search: meetingBrowseSearchSchema.parse({}) } },
  );
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
  expect(mockFetch.mock.calls[0][0]).toMatchObject({
    mode: "accessible",
    range: "all",
    limit: 25,
    browse: { scope: { kind: "all" }, attendedOnly: false },
  });
  rerender({ search: meetingBrowseSearchSchema.parse({ scope: "personal" }) });
  await waitFor(() => expect(result.current.discoveryComplete).toBe(true));
  await act(async () => {
    finishOld({
      meetings: [{ id: "private-old-source" }],
      discoveryComplete: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await waitFor(() => expect(result.current.items).toEqual([]));
  client.clear();
});

beforeEach(() => mockFetch.mockReset());
test.each([
  { attended: true },
  { range: "7" },
  { range: "90" },
  { archive: "archived" },
  { tags: "planning" },
  { channelId: "voice" },
  {
    range: "custom",
    startDate: "2026-01-01T00:00:00Z",
    endDate: "2026-02-01T00:00:00Z",
  },
])("server filter changes reset pagination: %j", async (patch) => {
  mockFetch.mockResolvedValue({
    meetings: [],
    hasMore: true,
    nextCursor: "page-2",
    discoveryComplete: false,
  });
  const { client, wrapper } = createBrowseHarness();
  const { result, rerender } = renderHook(
    ({ search }) => useMeetingBrowse(search),
    { wrapper, initialProps: { search: meetingBrowseSearchSchema.parse({}) } },
  );
  await waitFor(() => expect(result.current.hasMore).toBe(true));
  await act(async () => result.current.loadMore());
  await waitFor(() =>
    expect(mockFetch).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: "page-2" }),
    ),
  );
  rerender({ search: meetingBrowseSearchSchema.parse(patch) });
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(3));
  expect(mockFetch.mock.lastCall[0].cursor).toBeUndefined();
  expect(result.current.discoveryComplete).toBe(false);
  expect(result.current.items).toEqual([]);
  client.clear();
});

test("retry after a denied refetch reauthorizes the first page before showing retained rows", async () => {
  const oldRow = {
    id: "old",
    meetingId: "old",
    serverId: "guild",
    channelId: "voice",
    channelName: "Voice",
    timestamp: "2026-01-01T00:00:00Z",
    duration: 60,
    tags: [],
    audioAvailable: false,
    transcriptAvailable: false,
  };
  mockFetch.mockResolvedValue({
    meetings: [oldRow],
    hasMore: true,
    nextCursor: "next",
    discoveryComplete: false,
  });
  const { client, wrapper } = createBrowseHarness();
  const { result } = renderHook(
    () => useMeetingBrowse(meetingBrowseSearchSchema.parse({})),
    { wrapper },
  );
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  mockFetch.mockRejectedValueOnce(new Error("Forbidden"));
  await act(async () => {
    await result.current.refresh();
  });
  await waitFor(() => expect(result.current.items).toEqual([]));
  mockFetch.mockResolvedValue(emptyBrowsePage());
  await act(async () => result.current.loadMore());
  await waitFor(() => expect(result.current.discoveryComplete).toBe(true));
  expect(mockFetch.mock.lastCall[0].cursor).toBeUndefined();
  expect(result.current.items).toEqual([]);
  client.clear();
});

test("90 days requests the exact rolling custom range", async () => {
  mockFetch.mockResolvedValue(emptyBrowsePage());
  const { client, wrapper } = createBrowseHarness();
  const { result } = renderHook(
    () => useMeetingBrowse(meetingBrowseSearchSchema.parse({ range: "90" })),
    { wrapper },
  );
  await waitFor(() => expect(result.current.discoveryComplete).toBe(true));
  const input = mockFetch.mock.lastCall[0];
  expect(input.range).toBe("custom");
  expect(Date.parse(input.endDate) - Date.parse(input.startDate)).toBe(
    90 * 86400000,
  );
  client.clear();
});
test("an incomplete custom range pauses queries and explicit refresh until both endpoints exist", async () => {
  mockFetch.mockResolvedValue(emptyBrowsePage());
  const { client, wrapper } = createBrowseHarness();
  const { result } = renderHook(
    () =>
      useMeetingBrowse(
        meetingBrowseSearchSchema.parse({
          range: "custom",
          startDate: "2026-10-01T13:00:00.000Z",
        }),
      ),
    { wrapper },
  );
  await act(async () => {
    await result.current.refresh();
    result.current.loadMore();
  });
  expect(mockFetch).not.toHaveBeenCalled();
  expect(result.current.items).toEqual([]);
  expect(result.current.discoveryComplete).toBe(false);
  expect(result.current.isLoading).toBe(false);
  client.clear();
});

test.each(["30", "90"])(
  "refresh advances %s day bounds but continuation keeps its window",
  async (range) => {
    jest.useFakeTimers({
      doNotFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "setImmediate",
        "clearImmediate",
        "nextTick",
        "queueMicrotask",
        "performance",
      ],
    });
    jest.setSystemTime(new Date("2026-10-01T12:00:00Z"));
    mockFetch.mockImplementation(async (input) => ({
      meetings:
        input.endDate === "2026-10-02T12:00:00.000Z"
          ? [{ id: "new", timestamp: "2026-10-02T11:00:00Z", tags: [] }]
          : [],
      hasMore: !input.cursor,
      nextCursor: input.cursor ? undefined : "next",
      discoveryComplete: Boolean(input.cursor),
    }));
    const { client, wrapper } = createBrowseHarness();
    const { result, rerender, unmount } = renderHook(
      () => useMeetingBrowse(meetingBrowseSearchSchema.parse({ range })),
      { wrapper },
    );
    try {
      await waitFor(() => expect(result.current.hasMore).toBe(true));
      const initial = mockFetch.mock.calls[0][0];
      jest.setSystemTime(new Date("2026-10-02T12:00:00Z"));
      rerender();
      expect(mockFetch).toHaveBeenCalledTimes(1);
      act(() => result.current.loadMore());
      await waitFor(() => expect(result.current.discoveryComplete).toBe(true));
      expect(mockFetch.mock.lastCall[0]).toMatchObject({
        startDate: initial.startDate,
        endDate: initial.endDate,
        cursor: "next",
      });
      await act(async () => {
        await result.current.refresh();
      });
      await waitFor(() => expect(result.current.items).toHaveLength(1));
      expect(mockFetch.mock.lastCall[0]).toMatchObject({
        endDate: "2026-10-02T12:00:00.000Z",
      });
      expect(mockFetch.mock.lastCall[0].cursor).toBeUndefined();
    } finally {
      unmount();
      client.clear();
      jest.useRealTimers();
    }
  },
);

const meeting = {
  id: "record",
  meetingId: "meeting",
  serverId: "guild",
  serverName: "Current server",
  timestamp: "2026-10-01T12:00:00Z",
  tags: [],
};

function renderHomeBrowse() {
  const { client, wrapper } = createBrowseHarness();
  const available = new Set(["guild"]);
  const home = renderHook(
    (range: string) =>
      useMeetingBrowse(
        meetingBrowseSearchSchema.parse({ range }),
        true,
        available,
        5,
      ),
    { wrapper, initialProps: "7" },
  );
  return { client, ...home };
}

test.each([0, 4, 5])(
  "Home fills a filtered first page once, with %i visible rows",
  async (visible) => {
    const first = Array.from({ length: 5 }, (_, i) => ({
      ...meeting,
      id: String(i),
      serverId: i < visible ? "guild" : "removed",
    }));
    mockFetch
      .mockResolvedValueOnce({
        meetings: first,
        nextCursor: "second",
        hasMore: true,
      })
      .mockResolvedValue({
        meetings: [meeting],
        nextCursor: "third",
        hasMore: true,
      });
    const { client, result } = renderHomeBrowse();
    const ids = first.slice(0, visible).map((row) => row.id);
    if (visible < 5) ids.push(meeting.id);
    await waitFor(() =>
      expect(result.current.items.map((row) => row.id)).toEqual(ids),
    );
    expect(mockFetch.mock.calls.map(([input]) => input.cursor)).toEqual(
      visible < 5 ? [undefined, "second"] : [undefined],
    );
    expect(result.current.hasMore).toBe(true);
    client.clear();
  },
);

const partialPage = {
  meetings: [meeting, { ...meeting, id: "hidden", serverId: "removed" }],
  nextCursor: "more",
  hasMore: true,
};

const earlierPage = {
  ...emptyBrowsePage(),
  meetings: [{ ...meeting, id: "earlier" }],
};

async function homeWithTwoPages() {
  mockFetch
    .mockResolvedValueOnce(partialPage)
    .mockResolvedValueOnce(earlierPage);
  const home = renderHomeBrowse();
  await waitFor(() => expect(home.result.current.items).toHaveLength(2));
  return home;
}

test("a failed refill on focus keeps only the newly authorized first page", async () => {
  const { client, result } = await homeWithTwoPages();
  const error = { data: { code: "TOO_MANY_REQUESTS" } };
  mockFetch
    .mockResolvedValueOnce({
      ...partialPage,
      meetings: [{ ...meeting, id: "fresh" }],
      nextCursor: "fresh-cursor",
    })
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce(earlierPage);
  act(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await waitFor(() => expect(result.current.error).toBe(error));
  const ids = () => result.current.items.map((item) => item.id);
  expect(ids()).toEqual(["fresh"]);
  expect(result.current.isLoading).toBe(false);
  act(() => result.current.loadMore());
  await waitFor(() => expect(ids()).toEqual(["fresh", "earlier"]));
  expect(result.current.error).toBeNull();
  expect(mockFetch.mock.calls.map(([input]) => input.cursor)).toEqual([
    undefined,
    "more",
    undefined,
    "fresh-cursor",
    "fresh-cursor",
  ]);
  client.clear();
});

function deferPage() {
  let finish: (page: unknown) => void = () => {};
  mockFetch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  return (page: unknown) => act(async () => finish(page));
}

test.each([
  { name: "a visible first page", first: ["fresh"], shown: ["fresh"] },
  { name: "an empty first page", first: [], shown: [] },
  { name: "a row that moved up", first: ["earlier"], shown: [] },
])(
  "a refresh keeps the previous refill on screen while the next loads, with $name",
  async ({ first, shown }) => {
    const { client, result } = await homeWithTwoPages();
    const ids = () => result.current.items.map((item) => item.id);
    mockFetch.mockResolvedValueOnce({
      ...partialPage,
      meetings: first.map((id) => ({ ...meeting, id })),
      nextCursor: "fresh-cursor",
    });
    const finish = deferPage();
    await act(async () => {
      await result.current.refresh();
    });
    await waitFor(() =>
      expect(mockFetch.mock.lastCall[0].cursor).toBe("fresh-cursor"),
    );
    expect(result.current.isFetching).toBe(true);
    expect(result.current.isLoading).toBe(false);
    expect(ids()).toEqual([...shown, "earlier"]);
    await finish({
      ...emptyBrowsePage(),
      meetings: [{ ...meeting, id: "latest" }],
    });
    await waitFor(() => expect(ids()).toEqual([...first, "latest"]));
    client.clear();
  },
);

test("a denied refill is not shown again while the next refresh loads", async () => {
  const { client, result } = await homeWithTwoPages();
  const denied = { data: { code: "FORBIDDEN" } };
  mockFetch
    .mockResolvedValueOnce({ ...partialPage, nextCursor: "denied-cursor" })
    .mockRejectedValueOnce(denied);
  await act(async () => {
    await result.current.refresh();
  });
  await waitFor(() => expect(result.current.error).toBe(denied));
  mockFetch.mockResolvedValueOnce({
    ...partialPage,
    nextCursor: "next-cursor",
  });
  deferPage();
  act(() => {
    void result.current.refresh();
  });
  await waitFor(() =>
    expect(mockFetch.mock.lastCall[0].cursor).toBe("next-cursor"),
  );
  expect(result.current.items.map((item) => item.id)).toEqual(["record"]);
  client.clear();
});

test("retrying a failed page in a rolling range keeps the loaded pages", async () => {
  mockFetch
    .mockResolvedValueOnce({ ...earlierPage, nextCursor: "second" })
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue(earlierPage);
  const { client, wrapper } = createBrowseHarness();
  const { result } = renderHook(
    () => useMeetingBrowse(meetingBrowseSearchSchema.parse({ range: "30" })),
    { wrapper },
  );
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.error).toBeTruthy());
  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  const [initial] = mockFetch.mock.calls[0];
  expect(mockFetch.mock.lastCall[0].endDate).toBe(initial.endDate);
  client.clear();
});

test("a refresh with five visible meetings skips the previous refill", async () => {
  const { client, result } = await homeWithTwoPages();
  mockFetch.mockResolvedValue({
    ...partialPage,
    meetings: Array.from({ length: 5 }, (_, i) => ({
      ...meeting,
      id: String(i),
    })),
    nextCursor: "unused",
  });
  await act(async () => {
    await result.current.refresh();
  });
  await waitFor(() => expect(result.current.items).toHaveLength(5));
  expect(mockFetch).toHaveBeenCalledTimes(3);
  client.clear();
});

function emptyContinuation(nextCursor: string) {
  return {
    ...emptyBrowsePage(),
    hasMore: true,
    discoveryComplete: false,
    nextCursor,
  };
}

async function homeAfterManualPage() {
  mockFetch
    .mockResolvedValueOnce(emptyContinuation("second"))
    .mockResolvedValueOnce(emptyContinuation("third"))
    .mockResolvedValueOnce(emptyContinuation("fourth"));
  const home = renderHomeBrowse();
  const { result } = home;
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.hasMore).toBe(true);
  expect(mockFetch).toHaveBeenCalledTimes(2);
  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.isFetching).toBe(false));
  expect(mockFetch.mock.lastCall[0].cursor).toBe("third");
  return home;
}

async function homeWithVisibleManualPage() {
  const home = await homeAfterManualPage();
  const { result } = home;
  mockFetch.mockResolvedValueOnce(earlierPage);
  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  expect(mockFetch.mock.lastCall[0].cursor).toBe("fourth");
  return home;
}

test("Home lets the user check another page after two empty pages", async () => {
  const { client, result } = await homeWithVisibleManualPage();
  const limited = { data: { code: "TOO_MANY_REQUESTS" } };
  mockFetch.mockImplementation(async ({ cursor }) => {
    if (cursor === "fourth") throw limited;
    return emptyContinuation(cursor ? "fresh-third" : "fresh-second");
  });
  act(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await waitFor(() => expect(result.current.error).toBe(limited));
  await waitFor(() => expect(result.current.isFetching).toBe(false));
  expect(result.current.items).toEqual([]);

  const attempts = mockFetch.mock.calls.length;
  mockFetch.mockResolvedValueOnce(earlierPage);
  await act(async () => {
    await result.current.refresh();
  });
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  expect(
    mockFetch.mock.calls.slice(attempts).map(([input]) => input.cursor),
  ).toEqual(["fourth"]);
  client.clear();
});

test("a Home poll checks the current manual page directly regardless of depth", async () => {
  jest.useFakeTimers();
  try {
    let generation = 0;
    mockFetch.mockImplementation(async ({ cursor }) => {
      const [snapshot, page] = cursor
        ? cursor.split("-").map(Number)
        : [++generation, 1];
      return emptyContinuation(`${snapshot}-${page + 1}`);
    });
    const { client, result, unmount } = renderHomeBrowse();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    for (let page = 3; page <= 12; page++) {
      act(() => result.current.loadMore());
      await waitFor(() => expect(result.current.isFetching).toBe(false));
      expect(mockFetch.mock.lastCall[0].cursor).toBe(`1-${page}`);
    }
    const attempts = mockFetch.mock.calls.length;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(60_000);
    });
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(attempts + 3));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    const refreshed = mockFetch.mock.calls
      .slice(attempts)
      .map(([input]) => input.cursor);
    expect(refreshed.sort()).toEqual(["1-12", "2-2", undefined]);
    expect(result.current.items).toEqual([]);
    mockFetch.mockResolvedValueOnce(earlierPage);
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(mockFetch.mock.lastCall[0].cursor).toBe("1-13");
    unmount();
    client.clear();
  } finally {
    jest.useRealTimers();
  }
});

test("a manual page respects the refreshed date cutoff even with an older cursor", async () => {
  const { client, result } = await homeAfterManualPage();
  const recent = {
    ...meeting,
    id: "recent",
    timestamp: "2026-10-02T12:00:00Z",
  };
  mockFetch.mockResolvedValueOnce({
    ...emptyContinuation("fifth"),
    meetings: [recent, meeting],
  });
  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.items).toHaveLength(2));
  mockFetch
    .mockResolvedValueOnce({
      ...emptyContinuation("new-second"),
      range: {
        startDate: "2026-10-02T00:00:00.000Z",
        endDate: "2026-10-09T00:00:00.000Z",
      },
    })
    .mockResolvedValueOnce(emptyContinuation("new-third"));
  await act(async () => {
    await result.current.refresh();
  });
  await waitFor(() =>
    expect(result.current.items.map((item) => item.id)).toEqual(["recent"]),
  );
  expect(result.current.hasMore).toBe(false);
  client.clear();
});

test.each([
  {
    name: "an access denial on the first page of a refresh clears the preview",
    setup: homeWithTwoPages,
    firstPage: null,
  },
  {
    name: "an access denial on the second page of a refresh clears the preview",
    setup: homeWithTwoPages,
    firstPage: { ...partialPage, nextCursor: "new-page" },
  },
  {
    name: "a denial on the new preview hides an otherwise visible manual page",
    setup: homeWithVisibleManualPage,
    firstPage: emptyContinuation("new-second"),
  },
])("$name", async ({ setup, firstPage }) => {
  const { client, result } = await setup();
  if (firstPage) mockFetch.mockResolvedValueOnce(firstPage);
  const denied = { data: { code: "FORBIDDEN" } };
  mockFetch.mockRejectedValue(denied);
  await act(async () => {
    await result.current.refresh();
  });
  await waitFor(() => expect(result.current.error).toBe(denied));
  expect(result.current.items).toEqual([]);
  expect(result.current.rows).toEqual([]);
  client.clear();
});

test.each(["BAD_REQUEST", "FORBIDDEN", "UNAUTHORIZED"])(
  "Home can restart from a fresh preview after a rejected manual cursor (%s)",
  async (code) => {
    const { client, result } = await homeAfterManualPage();
    mockFetch.mockRejectedValueOnce({ data: { code } });
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.items).toEqual([]);
    mockFetch.mockImplementation(async ({ cursor }) =>
      emptyContinuation(cursor ? "new-third" : "new-second"),
    );
    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() =>
      expect(mockFetch.mock.lastCall[0].cursor).toBe("new-second"),
    );
    expect(
      mockFetch.mock.calls.filter(([input]) => input.cursor === "fourth"),
    ).toHaveLength(1);
    mockFetch.mockResolvedValueOnce(earlierPage);
    await act(async () => {
      await result.current.refresh();
    });
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(mockFetch.mock.lastCall[0].cursor).toBeUndefined();
    expect(result.current.error).toBeNull();
    client.clear();
  },
);

test("Home stops at newly visible results while restoring a manual page", async () => {
  const { client, result } = await homeAfterManualPage();
  mockFetch
    .mockResolvedValueOnce(emptyContinuation("new-second"))
    .mockResolvedValueOnce({
      ...earlierPage,
      nextCursor: "unused",
      hasMore: true,
    });
  await act(async () => {
    await result.current.refresh();
  });
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  expect(mockFetch).toHaveBeenCalledTimes(5);
  client.clear();
});

test("changing the Home date range clears manual paging", async () => {
  const { client, result, rerender } = await homeAfterManualPage();
  mockFetch
    .mockResolvedValueOnce(emptyContinuation("today-second"))
    .mockResolvedValueOnce(emptyContinuation("today-third"));
  rerender("today");
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(mockFetch.mock.lastCall[0].cursor).toBe("today-second");
  expect(mockFetch).toHaveBeenCalledTimes(5);
  client.clear();
});

test.each([
  { code: "TOO_MANY_REQUESTS", visible: true, cursor: "more" },
  { code: "BAD_REQUEST", visible: true, cursor: undefined },
  { code: "FORBIDDEN", visible: false, cursor: undefined },
  { code: "UNAUTHORIZED", visible: false, cursor: undefined },
])(
  "Home handles a failed refill ($code) until a manual retry",
  async ({ code, visible, cursor }) => {
    const error = { data: { code } };
    mockFetch
      .mockResolvedValueOnce(partialPage)
      .mockRejectedValueOnce(error)
      .mockResolvedValue(earlierPage);
    const { client, result } = renderHomeBrowse();
    const ids = () => result.current.items.map((item) => item.id);
    await waitFor(() => expect(result.current.error).toBe(error));
    expect(ids()).toEqual(visible ? ["record"] : []);
    expect(result.current.isLoading).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.discoveryComplete).toBe(true));
    expect(mockFetch.mock.calls.map(([input]) => input.cursor)).toEqual([
      undefined,
      "more",
      cursor,
    ]);
    expect(ids()).toEqual(cursor ? ["record", "earlier"] : ["earlier"]);
    client.clear();
  },
);

test("Home stops loading when a refill fails with no visible meetings", async () => {
  mockFetch
    .mockResolvedValueOnce({ ...partialPage, meetings: [] })
    .mockRejectedValue(new Error("Offline"));
  const { client, result } = renderHomeBrowse();
  await waitFor(() => expect(result.current.error).toBeTruthy());
  expect(result.current.isLoading).toBe(false);
  expect(result.current.items).toEqual([]);
  expect(mockFetch).toHaveBeenCalledTimes(2);
  client.clear();
});

test("a failed Home refresh hides previously loaded meetings", async () => {
  mockFetch
    .mockResolvedValueOnce({ ...emptyBrowsePage(), meetings: [meeting] })
    .mockRejectedValue(new Error("Offline"));
  const { client, result } = renderHomeBrowse();
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  await act(async () => {
    await result.current.refresh();
  });
  await waitFor(() => expect(result.current.items).toEqual([]));
  expect(result.current.error).toBeTruthy();
  client.clear();
});

test.each(["left", "settings only"])(
  "membership removal hides old rows after reauthorization for %s",
  async (reason) => {
    mockGuilds = [
      { id: "guild", name: "Current server", canManage: false },
      { id: "other", name: "Other server", canManage: false },
    ];
    mockFetch.mockReset().mockResolvedValue({
      meetings: [meeting],
      hasMore: true,
      nextCursor: "old-page",
      discoveryComplete: false,
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <MeetingBrowseProvider
          search={meetingBrowseSearchSchema.parse({
            scope: "guild",
            serverId: "guild",
          })}
          enabled
        >
          {children}
        </MeetingBrowseProvider>
      </QueryClientProvider>
    );
    const { result, rerender, unmount } = renderHook(useMeetingBrowseContext, {
      wrapper,
    });
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    mockGuilds = [...mockGuilds].reverse().map((guild) => ({ ...guild }));
    rerender();
    expect(result.current.items).toHaveLength(1);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    let finish: (value: unknown) => void = () => {};
    mockFetch.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mockGuilds =
      reason === "left"
        ? mockGuilds.filter((guild) => guild.id !== "guild")
        : mockGuilds.map((g) =>
            g.id === "guild" ? { ...g, canManage: true, canBrowse: false } : g,
          );
    rerender();
    expect(result.current.items).toEqual([]);
    expect(result.current.sources.some((source) => source.id === "guild")).toBe(
      false,
    );
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
    expect(mockFetch.mock.lastCall[0].cursor).toBeUndefined();
    await act(async () =>
      finish({
        meetings: [{ ...meeting, serverName: "Previous server" }],
        hasMore: false,
        discoveryComplete: true,
      }),
    );
    await waitFor(() => expect(result.current.discoveryComplete).toBe(true));
    expect(result.current.items).toHaveLength(0);
    expect(
      result.current.sources.filter((source) => source.id === "guild"),
    ).toEqual([]);
    unmount();
    client.clear();
  },
);
