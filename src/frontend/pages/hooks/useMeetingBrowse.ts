import { resolveNowMs } from "../../utils/now";
import { useMemo, useState } from "react";
import { hashKey, skipToken } from "@tanstack/react-query";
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
type VisiblePage = Pick<
  BrowsePage,
  "meetings" | "hasMore" | "discoveryComplete"
>;

function visibleMeetings(
  pages: readonly VisiblePage[] = [],
  available?: ReadonlySet<string>,
  query = "",
) {
  // A row can move between pages that were read at different times.
  const seen = new Set<string>();
  const rows = pages
    .flatMap((page) => page.meetings)
    .filter((row) => {
      const key = `${row.serverId}:${row.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return canListSource(row.serverId, available);
    });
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

const refreshMeetings = {
  refetchInterval: 60_000,
  refetchOnWindowFocus: "always",
} as const;

function usePreviewPage(
  input: ReturnType<typeof meetingBrowseQueryInput>,
  cursor: string | undefined,
  mode: "refill" | "manual",
) {
  const page = trpc.meetings.myList.useQuery(
    cursor ? { ...input, cursor } : skipToken,
    {
      gcTime: 0,
      retry: false,
      enabled: (query) => !!cursor && !query.state.error,
      // A fresh first page replaces its refill cursor. The manually selected
      // page has its own cursor and can recheck access directly in parallel.
      ...(mode === "manual" ? refreshMeetings : { staleTime: "static" }),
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
    refetch: page.refetch,
  };
}

// A manual cursor keeps its original date bounds. The head of the list can
// move forward while it is open, including at midnight in the Today view.
function currentPreviewPage(page?: BrowsePage, head?: BrowsePage) {
  if (!page || !head || !("range" in head)) return page;
  const cutoff = Date.parse(head.range.startDate);
  const meetings = page.meetings.filter(
    (row) => Date.parse(row.timestamp) >= cutoff,
  );
  return meetings.length === page.meetings.length
    ? page
    : {
        ...page,
        meetings,
        hasMore: false,
        discoveryComplete: true,
        nextCursor: null,
      };
}

// Each refresh gives the refill a new cursor and so a new query. Keep the last
// page on screen until that query settles. An error always drops it, so a denied
// page cannot come back on a later refresh.
function useRefillPage(
  input: ReturnType<typeof meetingBrowseQueryInput>,
  cursor: string | undefined,
  head?: BrowsePage,
) {
  const refill = usePreviewPage(input, cursor, "refill");
  const key = hashKey([input]);
  const [saved, setSaved] = useState<{ key: string; page: BrowsePage }>();
  if (saved && (!cursor || refill.error || saved.key !== key))
    setSaved(undefined);
  else if (refill.data && saved?.page !== refill.data)
    setSaved({ key, page: refill.data });
  if (!refill.isLoading || saved?.key !== key) return refill;
  return {
    ...refill,
    data: currentPreviewPage(saved.page, head),
    isLoading: false,
  };
}

function usePreviewPagination(
  input: ReturnType<typeof meetingBrowseQueryInput>,
  filterKey: string | undefined,
  refill: ReturnType<typeof useRefillPage>,
  head?: BrowsePage,
) {
  const [saved, setSaved] = useState<{ filterKey: string; cursor: string }>();
  const cursor = saved?.filterKey === filterKey ? saved?.cursor : undefined;
  if (saved && !cursor) setSaved(undefined);
  const page = usePreviewPage(input, cursor, "manual");
  const current = cursor ? page : refill;
  const manualPage = cursor ? currentPreviewPage(page.data, head) : undefined;
  const next = (manualPage ?? refill.data)?.nextCursor;
  return {
    manualPage,
    denied: current.denied,
    isLoading: current.isLoading,
    isFetching: refill.isFetching || current.isFetching,
    error: refill.error ?? current.error,
    restart: refill.restart || current.restart,
    retry: refill.error ? refill.refetch : current.refetch,
    advance: () => {
      if (filterKey && next) setSaved({ filterKey, cursor: next });
    },
    reset: () => setSaved(undefined),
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
  const refill = useRefillPage(input, cursor, pages[0]);
  const preview = refill.data
    ? visibleMeetings([...pages, refill.data], available, search)
    : base;
  const { manualPage, denied, ...controls } = usePreviewPagination(
    input,
    cursor && !refill.denied && !preview.items.length && preview.hasMore
      ? hashKey([input, search])
      : undefined,
    refill,
    pages[0],
  );
  const visible = manualPage
    ? visibleMeetings([manualPage], available, search)
    : preview;
  return {
    visible: denied ? visibleMeetings() : visible,
    ...controls,
  };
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
    ...refreshMeetings,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const showResults = canBrowse && query.isSuccess && query.isFetchedAfterMount;
  // Each filter input has its own query key. Never accumulate pages outside that key.
  const preview = useVisibleMeetings(
    input,
    showResults ? query.data.pages : [],
    available,
    search.q,
    limit,
  );
  const isFetching = query.isFetching || preview.isFetching;
  const error = query.error ?? preview.error;
  const refresh = () => {
    if (!canBrowse) return Promise.resolve(undefined);
    if (preview.error && !preview.restart) return preview.retry();
    if (preview.restart) preview.reset();
    if (
      (search.range === "30" || search.range === "90") &&
      rangeInput.endDate !== new Date(resolveNowMs()).toISOString()
    ) {
      setRefreshVersion((version) => version + 1);
      return Promise.resolve(undefined);
    }
    return query.refetch();
  };
  return {
    scope,
    ...preview.visible,
    isLoading:
      browseLoading(protectedQueriesReady, rangeReady, query) ||
      (preview.isLoading && preview.visible.items.length === 0),
    isFetching,
    error,
    refresh,
    loadMore: () => {
      if (!canBrowse || isFetching) return;
      // Retry within the current window. A refresh would move a rolling range
      // forward and discard the loaded pages.
      if (query.error) void query.refetch();
      else if (error) void refresh();
      else if (limit !== undefined) preview.advance();
      else if (query.hasNextPage) void query.fetchNextPage();
    },
  };
}
