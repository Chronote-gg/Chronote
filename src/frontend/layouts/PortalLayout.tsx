import { useDisclosure } from "@mantine/hooks";
import { Suspense } from "react";
import { Outlet, useRouterState, useSearch } from "@tanstack/react-router";
import { ProtectedSessionBoundary } from "../components/ProtectedSessionBoundary";
import { PortalLoading } from "../components/PortalLoading";
import { useAuth } from "../contexts/AuthContext";
import { useGuildContext } from "../contexts/GuildContext";
import {
  MeetingBrowseProvider,
  RECENT_MEETING_LIMIT,
} from "../contexts/MeetingBrowseContext";
import { useVisualMode } from "../hooks/useVisualMode";
import { meetingBrowseSearchSchema } from "../utils/meetingBrowseSearch";
import PortalShell from "./PortalShell";
import { AskDraftProvider } from "../features/ask/AskDraft";

export default function PortalLayout() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const { actorKey } = useAuth();
  return (
    <AskDraftProvider key={actorKey}>
      {pathname.startsWith("/portal/meetings/") ? (
        <ProtectedSessionBoundary>
          <Outlet />
        </ProtectedSessionBoundary>
      ) : (
        <PortalWorkspace pathname={pathname} />
      )}
    </AskDraftProvider>
  );
}

function usePortalBrowse(pathname: string) {
  const search = useSearch({ strict: false });
  const home = pathname === "/portal" || pathname === "/portal/";
  const meetings = pathname === "/portal/meetings";
  const filters = home ? { range: search.range ?? "7" } : search;
  const active = home || meetings;
  return {
    active,
    limit: home ? RECENT_MEETING_LIMIT : undefined,
    search: meetingBrowseSearchSchema.parse(active ? filters : {}),
  };
}

function PortalWorkspace({ pathname }: { pathname: string }) {
  const browse = usePortalBrowse(pathname);
  const [navbarOpened, navbarHandlers] = useDisclosure(false);
  const {
    state: authState,
    loading: authLoading,
    protectedQueriesReady,
  } = useAuth();
  const { loading: guildLoading } = useGuildContext();
  const visualMode = useVisualMode();
  const showNavbar =
    authState !== "unauthenticated" &&
    !pathname.startsWith("/portal/select-server");
  const isServerWorkspace = pathname.startsWith("/portal/server/");
  const accountChat = /^\/portal(?:\/ask)?\/?$/.test(pathname);
  const ask = /^\/portal\/(?:server\/[^/]+\/)?ask\/?$/.test(pathname);
  const useInnerScroll = !visualMode && ask;
  const headerContext = !showNavbar
    ? "portal-select"
    : isServerWorkspace
      ? "portal-server"
      : "portal-personal";

  const ready =
    authState === "authenticated" && !authLoading && protectedQueriesReady;
  const shell = (
    <PortalShell
      pathname={pathname}
      flowFooter={browse.active}
      visualMode={visualMode}
      useInnerScroll={authState === "unauthenticated" ? false : useInnerScroll}
      layoutNavbar={showNavbar}
      showNavbar={ready && showNavbar}
      navbarOpened={ready && navbarOpened}
      onNavbarToggle={ready ? navbarHandlers.toggle : () => {}}
      onNavbarClose={navbarHandlers.close}
      headerContext={headerContext}
    >
      <ProtectedSessionBoundary loading={guildLoading && !accountChat}>
        <Suspense fallback={<PortalLoading />}>
          <Outlet />
        </Suspense>
      </ProtectedSessionBoundary>
    </PortalShell>
  );
  return (
    <MeetingBrowseProvider
      search={browse.search}
      enabled={ready && browse.active}
      limit={browse.limit}
    >
      {shell}
    </MeetingBrowseProvider>
  );
}
