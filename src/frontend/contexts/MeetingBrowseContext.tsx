import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { trpc } from "../services/trpc";
import { startWebTiming } from "../services/responseTiming";
import { meetingDateRangeState } from "../utils/meetingBrowseDates";
import type { MeetingBrowseSearch } from "../utils/meetingBrowseSearch";
import { useMeetingBrowse } from "../pages/hooks/useMeetingBrowse";
import { useGuildContext } from "./GuildContext";
import type { MeetingSource } from "../components/MeetingSources";

export const RECENT_MEETING_LIMIT = 5;

// Measure one initial wait per visit. Page fetches, filter edits and polling
// have their own transport timings and must not inflate the visit count.
export function useMeetingListTiming(
  view: "home" | "meetings" | undefined,
  loading: boolean,
  error: boolean,
) {
  const finish = useMemo(
    () =>
      view &&
      startWebTiming({ layer: "journey", operation: "meetings.ready", view }),
    [view],
  );
  const attached = useRef(finish);
  useEffect(() => {
    attached.current = finish;
    return () => {
      attached.current = undefined;
      // Strict Mode immediately reattaches the same effect.
      queueMicrotask(() => {
        if (attached.current !== finish) finish?.("cancelled");
      });
    };
  }, [finish]);
  useEffect(() => {
    if (!loading) finish?.(error ? "error" : "success");
  }, [finish, loading, error]);
}

const MeetingBrowseContext = createContext<
  (ReturnType<typeof useMeetingBrowse> & { sources: MeetingSource[] }) | null
>(null);
export function MeetingBrowseProvider({
  children,
  search,
  enabled,
  limit,
}: {
  children: ReactNode;
  search: MeetingBrowseSearch;
  enabled: boolean;
  limit?: number;
}) {
  const { guilds: memberships, loading } = useGuildContext();
  const guilds = memberships.filter((guild) => guild.canBrowse !== false);
  const membershipKey = loading
    ? null
    : JSON.stringify([...new Set(guilds.map((guild) => guild.id))].sort());
  const [membership, setMembership] = useState({
    key: membershipKey,
    ready: true,
  });
  // The first list can load concurrently with membership discovery. Later
  // membership changes still invalidate every page before displaying it.
  if (membership.key !== membershipKey)
    setMembership({ key: membershipKey, ready: membership.key === null });
  const membershipReady = membership.key === membershipKey && membership.ready;
  const utils = trpc.useUtils();
  const browse = useMeetingBrowse(
    search,
    enabled && membershipReady,
    // The fresh list has already passed server-side access checks.
    loading ? undefined : new Set(guilds.map((g) => g.id)),
    limit,
  );
  const home = limit === RECENT_MEETING_LIMIT;
  useMeetingListTiming(
    enabled && meetingDateRangeState(search) === "ready"
      ? home
        ? "home"
        : "meetings"
      : undefined,
    !membershipReady || browse.isLoading || (!home && loading),
    Boolean(browse.error),
  );
  useEffect(() => {
    if (membershipReady) return;
    let current = true;
    void utils.meetings.myList.reset().then(() => {
      if (current) setMembership({ key: membershipKey, ready: true });
    });
    return () => {
      current = false;
    };
  }, [membershipKey, membershipReady, utils]);
  return (
    <MeetingBrowseContext.Provider
      value={{
        ...browse,
        isLoading: !membershipReady || browse.isLoading,
        sources: guilds,
      }}
    >
      {children}
    </MeetingBrowseContext.Provider>
  );
}
export function useMeetingBrowseContext() {
  const context = useContext(MeetingBrowseContext);
  if (!context) throw new Error("Meetings requires MeetingBrowseProvider");
  return context;
}
export function useOptionalMeetingBrowseContext() {
  return useContext(MeetingBrowseContext);
}
