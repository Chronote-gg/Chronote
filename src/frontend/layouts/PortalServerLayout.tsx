import Library from "../pages/Library";
import { useEffect } from "react";
import {
  Navigate,
  Outlet,
  useNavigate,
  useParams,
  useRouterState,
  useSearch,
} from "@tanstack/react-router";
import { useGuildContext } from "../contexts/GuildContext";
import { usePortalStore } from "../stores/portalStore";
import { useInvalidateMeetingLists } from "../hooks/useInvalidateMeetingLists";
import MeetingDrawerRoute from "../pages/library/components/MeetingDrawerRoute";

// The authorized detail response already resolves the channel for this meeting.
const noChannelOverrides = new Map<string, string>();

export default function PortalServerLayout() {
  const { serverId } = useParams({ strict: false }) as { serverId?: string };
  const navigateAsk = useNavigate({ from: "/portal/server/$serverId/ask" });
  const navigateLibrary = useNavigate({
    from: "/portal/server/$serverId/library",
  });
  const activeRouteId = useRouterState({
    select: (state) => state.matches[state.matches.length - 1]?.routeId,
  });
  const isAskRoute = activeRouteId === "/portal/server/$serverId/ask";
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const { selectedGuildId, setSelectedGuildId, guilds, loading } =
    useGuildContext();
  const setLastServerId = usePortalStore((state) => state.setLastServerId);
  const activeServerId = serverId ?? selectedGuildId ?? null;
  const selectedMeetingId =
    typeof search.meetingId === "string" ? search.meetingId : null;
  const canManageSelectedGuild =
    activeServerId != null &&
    guilds.find((guild) => guild.id === activeServerId)?.canManage === true;

  const invalidateMeetingLists = useInvalidateMeetingLists(activeServerId);

  useEffect(() => {
    if (!serverId || loading) return;
    if (selectedGuildId !== serverId) {
      setSelectedGuildId(serverId);
    }
    setLastServerId(serverId);
  }, [serverId, loading, selectedGuildId, setSelectedGuildId, setLastServerId]);

  if (activeRouteId === "/portal/server/$serverId/library") return <Library />;

  if (loading) {
    return null;
  }

  if (serverId && guilds.length > 0 && !guilds.some((g) => g.id === serverId)) {
    return <Navigate to="/portal/select-server" />;
  }

  return (
    <>
      <Outlet />
      <MeetingDrawerRoute
        opened={Boolean(selectedMeetingId && activeServerId)}
        selectedMeetingId={selectedMeetingId}
        selectedGuildId={activeServerId}
        canManageSelectedGuild={canManageSelectedGuild}
        channelNameMap={noChannelOverrides}
        invalidateMeetingLists={invalidateMeetingLists}
        onFullScreenChange={(fullScreen) =>
          (isAskRoute ? navigateAsk : navigateLibrary)({
            search: (prev) => ({
              ...prev,
              fullScreen: fullScreen ? true : undefined,
            }),
          })
        }
        onClose={() =>
          (isAskRoute ? navigateAsk : navigateLibrary)({
            search: (prev) => ({
              ...prev,
              meetingId: undefined,
              eventId: undefined,
              fullScreen: undefined,
            }),
          })
        }
      />
    </>
  );
}
