import { useEffect } from "react";
import { refreshAccess } from "./useAskConversationQueries";
import type { Dispatch, SetStateAction, RefObject } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../trpc/router";
import { trpc } from "../../services/trpc";
import {
  contextKey,
  contextSelection,
  type AskContextMeeting,
} from "./AskStartingState";
import { ALL_MEETINGS } from "../../../types/ask";

type StartingData = inferRouterOutputs<AppRouter>["ask"]["startingContext"];
type SearchData = inferRouterOutputs<AppRouter>["ask"]["searchMeetings"];
type Query<T> = { data?: T; isPending: boolean; isError: boolean };
type PickerResult<T> = {
  data?: T;
  isFetchedAfterMount: boolean;
  isFetching: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
};
function currentPickerResult<T>(enabled: boolean, result: PickerResult<T>) {
  const isError = enabled && Boolean(result.error);
  const isPending =
    enabled && !isError && (!result.isFetchedAfterMount || result.isFetching);
  return {
    data: enabled && !isPending && !isError ? result.data : undefined,
    isPending,
    isError,
    refetch: result.refetch,
  };
}

type SelectedContext = {
  enabled: boolean;
  serverId: string;
  contextMeetings: AskContextMeeting[];
  setContextMeetings: Dispatch<SetStateAction<AskContextMeeting[]>>;
  onContextRemoved: () => void;
};

function useSelectedContext({
  enabled,
  serverId,
  contextMeetings,
  setContextMeetings,
  onContextRemoved,
}: SelectedContext) {
  const selected = contextMeetings.length > 0;
  const query = trpc.ask.contextAccess.useQuery(
    { serverId, meetingIds: contextMeetings.map(contextSelection) },
    { enabled: enabled && selected, ...refreshAccess },
  );
  const current = currentPickerResult(enabled && selected, query);
  const verifiedContext = contextMeetings.filter((item) =>
    current.data?.includes(contextKey(item)),
  );
  const removed = verifiedContext.length !== contextMeetings.length;
  useEffect(() => {
    if (!removed || current.isPending) return;
    setContextMeetings(verifiedContext);
    onContextRemoved();
  }, [
    removed,
    current.isPending,
    verifiedContext,
    setContextMeetings,
    onContextRemoved,
  ]);
  return { verifiedContext, checkingContext: current.isPending || removed };
}

function pickerData(
  serverId: string,
  query: string,
  debouncedQuery: string,
  starting: Query<StartingData>,
  search: Query<SearchData>,
) {
  if (query !== debouncedQuery)
    return { meetings: [], loading: true, failed: false };
  if (!query.trim())
    return {
      meetings: starting.data?.meetings ?? [],
      coverage: starting.data?.coverage.status,
      loading: starting.isPending,
      failed: starting.isError,
    };
  return {
    meetings: (search.data?.hits ?? []).map((hit) => ({
      serverId: serverId === ALL_MEETINGS ? hit.meeting.serverId : undefined,
      id: hit.meeting.id,
      title: hit.title,
      timestamp: hit.startedAt,
    })),
    coverage: search.data?.coverage.status,
    semanticCoverage: search.data?.coverage.semanticStatus,
    nextCursor: search.data?.nextCursor,
    loading: search.isPending,
    failed: search.isError,
  };
}
export function canShowAskStarting(options: {
  serverId: string | null;
  listMode: string;
  isArchived: boolean;
  listBusy: boolean;
  conversationBusy: boolean;
  listError: unknown;
  conversationError: unknown;
  askAccessAllowed: boolean;
}) {
  return Boolean(
    options.serverId &&
    options.listMode === "mine" &&
    !options.isArchived &&
    !options.listBusy &&
    !options.conversationBusy &&
    !options.listError &&
    !options.conversationError &&
    options.askAccessAllowed,
  );
}
export function useAskMeetingPicker({
  selectedGuildId,
  askAccessAllowed,
  searchEnabled,
  startingVisible,
  settingsReady,
  messageCount,
  meetingQuery,
  debouncedMeetingQuery,
  meetingCursor,
  contextMeetings,
  setMeetingQuery,
  setMeetingCursor,
  setContextMeetings,
  onContextRemoved,
  setDraft,
  inputRef,
  pickerOpen,
}: {
  selectedGuildId: string | null;
  askAccessAllowed: boolean;
  searchEnabled: boolean;
  startingVisible: boolean;
  settingsReady: boolean;
  messageCount: number;
  meetingQuery: string;
  debouncedMeetingQuery: string;
  meetingCursor?: string;
  contextMeetings: AskContextMeeting[];
  setMeetingQuery: (query: string) => void;
  setMeetingCursor: (cursor: string | undefined) => void;
  setContextMeetings: Dispatch<SetStateAction<AskContextMeeting[]>>;
  onContextRemoved: () => void;
  setDraft: (draft: string) => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  pickerOpen: boolean;
}) {
  const serverId = selectedGuildId ?? "";
  const enabled = Boolean(serverId && askAccessAllowed && settingsReady);
  const showStarting =
    enabled && ((startingVisible && !messageCount) || pickerOpen);
  const showSearch =
    enabled &&
    pickerOpen &&
    searchEnabled &&
    Boolean(debouncedMeetingQuery.trim());
  const starting = trpc.ask.startingContext.useQuery(
    { serverId },
    { enabled: showStarting, ...refreshAccess },
  );
  const search = trpc.ask.searchMeetings.useQuery(
    {
      serverId,
      query: debouncedMeetingQuery,
      cursor: meetingCursor,
      pageSize: 10,
    },
    { enabled: showSearch, ...refreshAccess },
  );
  const selection = useSelectedContext({
    enabled,
    serverId,
    contextMeetings,
    setContextMeetings,
    onContextRemoved,
  });
  const startingContextQuery = currentPickerResult(showStarting, starting);
  const meetingSearchQuery = currentPickerResult(showSearch, search);
  const data = pickerData(
    serverId,
    meetingQuery,
    debouncedMeetingQuery,
    startingContextQuery,
    meetingSearchQuery,
  );
  const pickerProps = {
    ...data,
    searchQuery: meetingQuery,
    onSearchChange: (value: string) => {
      setMeetingQuery(value);
      setMeetingCursor(undefined);
    },
    onLoadMore: data.nextCursor
      ? () => setMeetingCursor(data.nextCursor ?? undefined)
      : undefined,
    selectedIds: contextMeetings.map(contextKey),
    onRetry: () => {
      void (meetingQuery.trim()
        ? meetingSearchQuery.refetch()
        : startingContextQuery.refetch());
    },
    onExample: (question: string) => {
      setDraft(question);
      inputRef.current?.focus({ preventScroll: true });
    },
    onSelect: (meeting: AskContextMeeting) => {
      setContextMeetings((current) =>
        current.some((item) => contextKey(item) === contextKey(meeting))
          ? current
          : [...current, meeting].slice(0, 3),
      );
      if (!pickerOpen) inputRef.current?.focus({ preventScroll: true });
    },
  };
  return { startingContextQuery, pickerProps, ...selection };
}
