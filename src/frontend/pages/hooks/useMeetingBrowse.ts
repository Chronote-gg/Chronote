import { resolveNowMs } from "../../utils/now";
import { useMemo, useState } from "react";
import { skipToken } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../trpc/router";
import type { MeetingBrowseScope } from "../../../types/meetingBrowse";
import { useAuth } from "../../contexts/AuthContext";
import { trpc } from "../../services/trpc";
import { meetingDateRangeState } from "../../utils/meetingBrowseDates";
import type { MeetingBrowseSearch } from "../../utils/meetingBrowseSearch";
import {
  deriveMeetingSummary,
  filterMeetingItems,
  formatChannelLabel,
  formatDateLabel,
  formatMeetingDurationLabel,
  formatRelativeRecencyLabel,
  resolveMeetingTitle,
} from "../../utils/meetingLibrary";
import type { MeetingListItem } from "../library/types";

export function meetingBrowseScope(
  search: MeetingBrowseSearch,
): MeetingBrowseScope {
  return search.scope === "guild" && search.serverId
    ? { kind: "guild", serverId: search.serverId }
    : search.scope === "personal"
      ? { kind: "personal" }
      : { kind: "all" };
}
function meetingBrowseRangeInput(search: MeetingBrowseSearch) {
  if (search.range === "today")
    return {
      range: "today" as const,
      timeZoneOffsetMinutes: new Date().getTimezoneOffset(),
    };
  if (search.range === "7") return { range: "past_7_days" as const };
  if (search.range === "30" || search.range === "90") {
    const now = new Date(resolveNowMs());
    return {
      range: "custom" as const,
      startDate: new Date(
        now.getTime() - Number(search.range) * 86400000,
      ).toISOString(),
      endDate: now.toISOString(),
    };
  }
  if (search.range === "custom")
    return {
      range: "custom" as const,
      startDate: search.startDate,
      endDate: search.endDate,
    };
  return { range: "all" as const };
}
function meetingBrowseQueryInput(
  search: MeetingBrowseSearch,
  scope: MeetingBrowseScope,
  rangeInput: ReturnType<typeof meetingBrowseRangeInput>,
  limit = 25,
) {
  return {
    mode: "accessible" as const,
    limit,
    ...rangeInput,
    browse: {
      scope,
      attendedOnly: search.attended,
      channelId: search.channelId,
    },
    tags: search.tags
      ? [
          ...new Set(
            search.tags
              .split(",")
              .map((tag) => tag.trim())
              .filter(Boolean),
          ),
        ].sort()
      : undefined,
    archivedOnly: search.archive === "archived" ? true : undefined,
    includeArchived: search.archive !== "active",
  };
}
function canListSource(
  serverId: string | undefined,
  available: ReadonlySet<string> | undefined,
) {
  if (!available) return true;
  return (
    !!serverId && (serverId.startsWith("personal:") || available.has(serverId))
  );
}

function browseLoading(
  ready: boolean,
  rangeReady: boolean,
  query: {
    isLoading: boolean;
    isFetching: boolean;
    isFetchedAfterMount: boolean;
  },
) {
  if (!ready) return true;
  if (!rangeReady) return false;
  return query.isLoading || (!query.isFetchedAfterMount && query.isFetching);
}

type BrowsePage = inferRouterOutputs<AppRouter>["meetings"]["myList"];

function visibleMeetings(
  pages: readonly BrowsePage[] = [],
  available?: ReadonlySet<string>,
  query = "",
) {
  const rows = pages
    .flatMap((page) => page.meetings)
    .filter((row) => canListSource(row.serverId, available));
  const candidates: MeetingListItem[] = rows.map((row) => {
    const meeting = { ...row, notes: "" };
    const channelLabel = formatChannelLabel(row.channelName, row.channelId);
    return {
      ...meeting,
      channelLabel,
      title: resolveMeetingTitle({ ...row, channelLabel }),
      summary: deriveMeetingSummary(meeting),
      dateLabel: formatDateLabel(row.timestamp),
      durationLabel: formatMeetingDurationLabel(meeting),
      recencyLabel: formatRelativeRecencyLabel(row.timestamp, resolveNowMs()),
    };
  });
  const items = filterMeetingItems(candidates, {
    query,
    selectedTags: [],
    selectedChannel: null,
    selectedRange: "all",
  });
  const latest = pages.at(-1);
  return {
    rows,
    items,
    hasMore: latest?.hasMore === true,
    discoveryComplete: latest?.discoveryComplete === true,
  };
}

// An infinite query refetches all its pages together. Home must be able to
// publish a newly authorized first page even if its optional refill fails.
function usePreviewRefill(
  input: ReturnType<typeof meetingBrowseQueryInput>,
  firstCursor: string | undefined,
) {
  // A new first page issues a new cursor. Only follow later pages when the
  // user explicitly asks to check beyond an entirely filtered preview.
  const [manual, setManual] = useState<{ start: string; cursor: string }>();
  const cursor = manual?.start === firstCursor ? manual?.cursor : firstCursor;
  const page = trpc.meetings.myList.useQuery(
    cursor ? { ...input, cursor } : skipToken,
    {
      gcTime: 0,
      staleTime: "static",
      trpc: { abortOnUnmount: true },
    },
  );
  const code = page.error?.data?.code;
  const denied = code === "UNAUTHORIZED" || code === "FORBIDDEN";
  return {
    data: page.isSuccess && page.isFetchedAfterMount ? page.data : undefined,
    error: page.error,
    isLoading: page.isLoading,
    isFetching: page.isFetching,
    denied,
    restart: denied || code === "BAD_REQUEST",
    loadMore: () => {
      if (page.error) void page.refetch();
      else if (firstCursor && page.data?.nextCursor)
        setManual({ start: firstCursor, cursor: page.data.nextCursor });
    },
  };
}

function useVisibleMeetings(
  input: ReturnType<typeof meetingBrowseQueryInput>,
  pages: readonly BrowsePage[],
  available: ReadonlySet<string> | undefined,
  search: string | undefined,
  limit: number | undefined,
) {
  const base = visibleMeetings(pages, available, search);
  const cursor =
    limit !== undefined && base.items.length < limit
      ? (pages[0]?.nextCursor ?? undefined)
      : undefined;
  const refill = usePreviewRefill(input, cursor);
  if (refill.denied) return { visible: visibleMeetings(), refill };
  const visible = refill.data
    ? visibleMeetings([...pages, refill.data], available, search)
    : base;
  return { visible, refill };
}

export function useMeetingBrowse(
  search: MeetingBrowseSearch,
  enabled = true,
  available?: ReadonlySet<string>,
  limit?: number,
) {
  const { protectedQueriesReady } = useAuth();
  const scope = meetingBrowseScope(search);
  const rangeReady = meetingDateRangeState(search) === "ready";
  const canBrowse = enabled && protectedQueriesReady && rangeReady;
  const [refreshVersion, setRefreshVersion] = useState(0);
  const rangeInput = useMemo(
    () => meetingBrowseRangeInput(search),
    [search.range, search.startDate, search.endDate, refreshVersion],
  );
  const input = meetingBrowseQueryInput(search, scope, rangeInput, limit);
  const query = trpc.meetings.myList.useInfiniteQuery(input, {
    enabled: canBrowse,
    placeholderData: undefined,
    gcTime: 0,
    refetchOnMount: "always",
    refetchInterval: 60_000,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchOnWindowFocus: "always",
  });
  const showResults = canBrowse && query.isSuccess && query.isFetchedAfterMount;
  // Each filter input has its own query key. Never accumulate pages outside that key.
  const { visible, refill } = useVisibleMeetings(
    input,
    showResults ? query.data.pages : [],
    available,
    search.q,
    limit,
  );
  const isFetching = query.isFetching || refill.isFetching;
  return {
    scope,
    ...visible,
    isLoading:
      browseLoading(protectedQueriesReady, rangeReady, query) ||
      (refill.isLoading && visible.items.length === 0),
    isFetching,
    error: query.error ?? refill.error,
    loadMore: () => {
      if (!canBrowse || isFetching) return;
      if (query.error || refill.restart) {
        void query.refetch();
        return;
      }
      if (limit !== undefined) refill.loadMore();
      else if (query.hasNextPage) void query.fetchNextPage();
    },
    refresh: () => {
      if (!canBrowse) return Promise.resolve(undefined);
      if (
        (search.range === "30" || search.range === "90") &&
        rangeInput.endDate !== new Date(resolveNowMs()).toISOString()
      ) {
        setRefreshVersion((version) => version + 1);
        return Promise.resolve(undefined);
      }
      return query.refetch();
    },
  };
}
