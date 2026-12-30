import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { trpc } from "../services/trpc";
import type { MeetingBrowseSearch } from "../utils/meetingBrowseSearch";
import { useMeetingBrowse } from "../pages/hooks/useMeetingBrowse";
import { useGuildContext } from "./GuildContext";
import type { MeetingSource } from "../components/MeetingSources";

export const RECENT_MEETING_LIMIT = 5;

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
