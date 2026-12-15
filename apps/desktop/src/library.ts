import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "./desktopBridge";
import type {
  DesktopLibraryFilter,
  DesktopMeeting,
  DesktopMeetingKey,
  DesktopMeetingDetails,
  DesktopMeetingPage,
  DesktopMeetingRequests,
  DesktopMeetingResponses,
  PersonalMeetingReceipt,
} from "../../../src/types/desktopMeetings";

type Identity = { apiBaseUrl: string; userId: string };
export type LibraryAccount = Identity & {
  deny: (reason: unknown) => void;
  forget: (item: MeetingKey) => void;
  observed: (item: MeetingKey, details: DesktopMeetingDetails) => void;
  changed: (item: MeetingKey, receipt: PersonalMeetingReceipt) => void;
};
export type Filter = DesktopLibraryFilter;
export type Meeting = DesktopMeeting;
export type MeetingKey = DesktopMeetingKey;
export const noFilters: Filter = {
  scope: { kind: "all" },
  range: "all",
  archivedOnly: false,
  attendedOnly: false,
};

export function portalLibraryPath(filter: Filter, search: string) {
  const params = new URLSearchParams();
  const { scope, range, startDate, endDate, tags, channelId } = filter;
  if (scope.kind !== "all") params.set("scope", scope.kind);
  if (scope.kind === "guild") {
    params.set("serverId", scope.serverId);
    if (channelId) params.set("channelId", channelId);
  }
  if (range !== "all")
    params.set("range", range === "past_7_days" ? "7" : range);
  if (startDate) params.set("startDate", startDate);
  if (endDate) params.set("endDate", endDate);
  if (filter.attendedOnly) params.set("attended", "true");
  if (filter.archivedOnly) params.set("archive", "archived");
  else if (filter.includeArchived) params.set("archive", "all");
  if (tags?.length) params.set("tags", tags.join(","));
  if (search.trim()) params.set("q", search.trim());
  return "/portal/meetings" + (params.size ? "?" + params : "");
}

export const isLive = (status: string) =>
  status === "in_progress" || status === "starting";

export const sameMeeting = (a: MeetingKey, b: MeetingKey) =>
  a.id === b.id && a.serverId === b.serverId;
export const displayDate = (value: string) =>
  new Date(value).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
export function duration(seconds: number) {
  if (seconds <= 0) return "";
  if (seconds < 60) return Math.max(1, Math.floor(seconds)) + " sec";
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? minutes + " min"
    : Math.floor(minutes / 60) + "h " + (minutes % 60) + "m";
}
export function readMeetings<K extends keyof DesktopMeetingRequests>(
  account: LibraryAccount,
  kind: K,
  input: DesktopMeetingRequests[K],
) {
  const { apiBaseUrl, userId } = account;
  return invoke<DesktopMeetingResponses[K]>("read_desktop_meetings", {
    apiBaseUrl,
    userId,
    query: { ...input, kind },
  }).catch((reason) => {
    if (reason === "invalid_token" || reason === "insufficient_scope")
      account.deny(reason);
    if (reason === "meeting_unavailable" && kind === "detail" && "id" in input)
      account.forget(input);
    throw reason;
  });
}
export function libraryError(error: unknown) {
  switch (error) {
    case "invalid_token":
    case "insufficient_scope":
      return "Sign out and reconnect to give Desktop access to meetings.";
    case "meeting_unavailable":
      return "This meeting is no longer available to your account.";
    case "invalid_request":
      return "These filters or this page have expired. Refresh your meetings.";
    case "rate_limited":
      return "Too many requests. Try again in a moment.";
    case "live_unavailable":
      return "The live transcript is unavailable. The meeting may have ended.";
    default:
      return "Could not reach your meeting library. You can still use the recorder.";
  }
}

function append(previous: DesktopMeetingPage, more: DesktopMeetingPage) {
  const seen = new Set(
    previous.meetings.map((item) => item.serverId + "|" + item.id),
  );
  return {
    ...previous,
    nextCursor: more.nextCursor,
    meetings: [
      ...previous.meetings,
      ...more.meetings.filter(
        (item) => !seen.has(item.serverId + "|" + item.id),
      ),
    ],
  };
}
const empty: DesktopMeetingPage = {
  meetings: [],
  servers: [],
  nextCursor: null,
};

type LibraryChange = Partial<
  Pick<
    Meeting,
    | "title"
    | "tags"
    | "status"
    | "duration"
    | "captureNotice"
    | "summary"
    | "archived"
  >
>;

function updatedList(
  items: Meeting[],
  key: MeetingKey,
  changes: LibraryChange,
  filter: Filter,
) {
  return items.flatMap((item) => {
    if (!sameMeeting(item, key)) return [item];
    const row = { ...item, ...changes };
    if (!filter.includeArchived && row.archived !== filter.archivedOnly)
      return [];
    if (filter.tags?.length) {
      const tags = new Set(row.tags.map((tag) => tag.toLowerCase()));
      if (!filter.tags.every((tag) => tags.has(tag.toLowerCase()))) return [];
    }
    return [row];
  });
}

export function matchesMeeting(m: Meeting, query: string) {
  return [m.title, m.summary, m.channelName, m.serverName, ...m.tags]
    .join(" ")
    .toLocaleLowerCase()
    .includes(query);
}

export function useLibrary(
  { apiBaseUrl, userId }: Identity,
  enabled: boolean,
  readyId?: string,
) {
  const [filter, setFilter] = useState(noFilters);
  const [page, setPage] = useState(empty);
  const [recent, setRecent] = useState<Meeting[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [accessError, setAccessError] = useState<string>();
  const update = useCallback(
    (key: MeetingKey, changes: LibraryChange) => {
      setPage((current) => ({
        ...current,
        meetings: updatedList(current.meetings, key, changes, filter),
      }));
      setRecent((current) => updatedList(current, key, changes, noFilters));
    },
    [filter],
  );
  const account = useMemo<LibraryAccount>(
    () => ({
      apiBaseUrl,
      userId,
      deny(reason) {
        setPage(empty);
        setRecent([]);
        setLoading(false);
        setAccessError(libraryError(reason));
      },
      changed(key, { edit, title, tags }) {
        update(key, {
          archived: edit.archived,
          ...(title !== undefined && { title }),
          ...(tags && { tags }),
        });
      },
      observed(key, details) {
        const { title, status, duration, captureNotice, summary, tags, edit } =
          details;
        update(key, {
          title,
          status,
          duration,
          captureNotice,
          summary,
          tags,
          ...(edit && { archived: edit.archived }),
        });
      },
      forget(key) {
        const keep = (meeting: Meeting) => !sameMeeting(meeting, key);
        setPage((current) => ({
          ...current,
          meetings: current.meetings.filter(keep),
        }));
        setRecent((current) => current.filter(keep));
      },
    }),
    [apiBaseUrl, userId, update],
  );
  useEffect(() => {
    if (!enabled || accessError) return;
    let current = true;
    setLoading(true);
    setError(null);
    if (!cursor)
      setPage((prev) => ({
        ...empty,
        servers: prev.servers,
        searchAvailable: prev.searchAvailable,
        actionsAvailable: prev.actionsAvailable,
      }));
    void readMeetings(account, "browse", {
      ...filter,
      cursor,
      timeZoneOffsetMinutes: new Date().getTimezoneOffset(),
    })
      .then((result) => {
        if (!current) return;
        setPage((previous) => (cursor ? append(previous, result) : result));
        if (!cursor && filter === noFilters)
          setRecent(result.meetings.slice(0, 4));
      })
      .catch((reason) => {
        if (current) setError(libraryError(reason));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [account, filter, enabled, cursor, revision, accessError]);
  useEffect(() => {
    if (readyId) {
      setCursor(undefined);
      setRevision((n) => n + 1);
    }
  }, [readyId]);
  function change(next: Filter) {
    setCursor(undefined);
    setFilter(next);
  }
  function reset() {
    change(noFilters);
    setSearch("");
  }
  function refresh() {
    setAccessError(undefined);
    setCursor(undefined);
    setRevision((n) => n + 1);
  }
  const query = search.trim().toLocaleLowerCase();
  const results = query
    ? page.meetings.filter((m) => matchesMeeting(m, query))
    : page.meetings;
  function more() {
    if (loading || !page.nextCursor) return;
    if (cursor === page.nextCursor) setRevision((n) => n + 1);
    else setCursor(page.nextCursor);
  }
  return {
    account,
    page,
    results,
    recent,
    filter,
    change,
    search,
    setSearch,
    enabled,
    loading,
    error: accessError ?? error,
    accessError,
    refresh,
    reset,
    more,
  };
}
export type Library = ReturnType<typeof useLibrary>;

export function meetingSource(library: Library, key: MeetingKey) {
  const matches = (row: Meeting) => sameMeeting(row, key);
  const row =
    library.page.meetings.find(matches) ?? library.recent.find(matches);
  if (row && !row.personal)
    return (
      [row.serverName, row.channelName].filter(Boolean).join(" / ") || undefined
    );
  return library.page.servers.find((server) => server.id === key.serverId)
    ?.name;
}
