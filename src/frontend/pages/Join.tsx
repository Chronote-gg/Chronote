import { useEffect, useState } from "react";
import { Alert, Button, Container, Stack, Text, Title } from "@mantine/core";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useAuth } from "../contexts/AuthContext";
import { FirstMeetingEmptyState } from "./library/components/FirstMeetingEmptyState";
import ServerPicker from "../components/ServerPicker";
import { trpc } from "../services/trpc";
import { track } from "../services/analytics";
import { buildInstallUrl } from "../utils/discordInvite";
import type { FirstMeetingState } from "../../types/firstMeeting";

function stateCopy(state: FirstMeetingState): string {
  switch (state.kind) {
    case "guide":
      return "Record your first meeting.";
    case "recording":
      return "Recording in progress";
    case "processing":
      return "Preparing your notes";
    case "ready":
      return "Your notes are ready";
    case "saved":
      return "Notes saved";
    case "delivery_attention":
      return state.delivery === "partial"
        ? "Notes saved. Some notes could not be posted to Discord."
        : "Notes saved. Discord delivery failed.";
    case "attention": {
      const messages = {
        interrupted: "Recording interrupted",
        no_notes: "No notes were generated",
        processing_failed: "Notes processing failed",
        status_unknown: "Meeting status unavailable",
      };
      return messages[state.reason];
    }
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}

function MeetingResult({
  state,
  stale,
}: {
  state: FirstMeetingState;
  stale: boolean;
}) {
  if (state.kind === "guide") {
    return stale ? null : (
      <Text c="dimmed">Recent meetings you can open will appear here.</Text>
    );
  }
  const live = state.kind === "recording" || state.kind === "processing";
  const saved =
    state.kind === "ready" ||
    state.kind === "saved" ||
    state.kind === "delivery_attention";
  return (
    <>
      <Title order={2} fz={24}>
        {stale && live ? "Last verified meeting" : stateCopy(state)}
      </Title>
      <Text>{state.meeting.title}</Text>
      {state.meeting.captureNotice ? (
        <Alert color="orange">{state.meeting.captureNotice}</Alert>
      ) : null}
      {state.meeting.recoveryNotice ? (
        <Alert color="orange">{state.meeting.recoveryNotice}</Alert>
      ) : null}
      {saved ? (
        <Button component="a" href={state.meeting.portalUrl}>
          Open meeting
        </Button>
      ) : !stale && state.meeting.discordUrl ? (
        <Button component="a" href={state.meeting.discordUrl}>
          View recording
        </Button>
      ) : null}
      {state.kind === "delivery_attention" ? (
        <Text size="sm" c="dimmed">
          Check Chronote's permissions in the notes channel.
        </Text>
      ) : null}
    </>
  );
}

function matchesTarget(
  state: FirstMeetingState | undefined,
  historyId?: string,
) {
  if (!state || state.kind === "guide" || !historyId) return state;
  return state.meeting.historyId === historyId ? state : undefined;
}

function accessDenied(code?: string) {
  return (
    code === "FORBIDDEN" || code === "UNAUTHORIZED" || code === "NOT_FOUND"
  );
}

function MeetingProgress({
  serverId,
  historyId,
}: {
  serverId: string;
  historyId?: string;
}) {
  const navigate = useNavigate({ from: "/join" });
  const [verified, setVerified] = useState<FirstMeetingState>();
  const progress = trpc.meetings.firstMeeting.useQuery(
    { serverId, historyId },
    {
      retry: false,
      placeholderData: undefined,
      refetchOnWindowFocus: "always",
      refetchIntervalInBackground: false,
      refetchInterval: (query) => {
        if (query.state.error || document.visibilityState !== "visible")
          return false;
        const kind = query.state.data?.kind;
        return kind === "recording" || kind === "processing" ? 10_000 : false;
      },
    },
  );
  const errorCode = progress.error?.data?.code;
  const denied = accessDenied(errorCode);
  const current = matchesTarget(
    progress.isSuccess && !progress.isPlaceholderData
      ? progress.data
      : undefined,
    historyId,
  );
  const displayed = denied
    ? undefined
    : (current ?? matchesTarget(verified, historyId));

  useEffect(() => {
    if (denied) {
      setVerified(undefined);
      return;
    }
    if (!current) return;
    setVerified(current);
    if (current.kind !== "guide" && !historyId) {
      void navigate({
        search: { serverId, historyId: current.meeting.historyId },
        replace: true,
      });
    }
  }, [current, denied, historyId, navigate, serverId]);

  return (
    <section
      data-testid="first-meeting-progress"
      style={{
        borderTop: "1px solid var(--mantine-color-default-border)",
        paddingTop: "1.25rem",
      }}
    >
      <Stack gap="sm" align="flex-start">
        {progress.error ? (
          <Alert color={denied ? "orange" : "gray"} role="status">
            {denied
              ? "This meeting or server is unavailable. Check your access in Discord."
              : "Status unavailable. Check again to refresh it."}
          </Alert>
        ) : progress.isLoading ? (
          <Text c="dimmed">Checking meeting status...</Text>
        ) : null}
        {displayed ? (
          <MeetingResult state={displayed} stale={Boolean(progress.error)} />
        ) : null}
        <Button variant="subtle" onClick={() => void progress.refetch()}>
          Check again
        </Button>
      </Stack>
    </section>
  );
}

function useJoinServers(
  serverId: string | undefined,
  auth: ReturnType<typeof useAuth>,
) {
  const { state: authState, protectedQueriesReady, loading } = auth;
  const servers = trpc.servers.listEligible.useQuery(undefined, {
    enabled: authState === "authenticated" && protectedQueriesReady,
    retry: false,
  });
  const guilds = servers.data?.guilds ?? [];
  const verifiedServer =
    authState === "authenticated" &&
    protectedQueriesReady &&
    !servers.isLoading &&
    !servers.error
      ? guilds.find((guild) => guild.id === serverId)
      : undefined;
  const ready =
    !loading &&
    (authState !== "authenticated" ||
      (protectedQueriesReady && !servers.isLoading));
  return { servers, guilds, verifiedServer, ready };
}

export default function Join() {
  const auth = useAuth();
  const { state: authState, loginUrl, loading, actorKey } = auth;
  const { serverId, historyId } = useSearch({ from: "/marketing/join" });
  const navigate = useNavigate({ from: "/join" });
  const [choosing, setChoosing] = useState(false);
  const { servers, guilds, verifiedServer, ready } = useJoinServers(
    serverId,
    auth,
  );
  const discordUrl = verifiedServer
    ? `https://discord.com/channels/${verifiedServer.id}`
    : "https://discord.com/channels/@me";
  const portalUrl = verifiedServer
    ? `/portal/meetings?scope=guild&serverId=${verifiedServer.id}`
    : "/portal";

  return (
    <Container
      size={1040}
      pt={{ base: 24, md: 48 }}
      pb={{ base: 48, md: 80 }}
      px={0}
    >
      <Stack gap="xl">
        <FirstMeetingEmptyState
          actorKey={actorKey}
          entry="join"
          serverId={verifiedServer?.id}
          serverName={verifiedServer?.name}
          canManage={verifiedServer?.canManage}
          discordUrl={discordUrl}
          portalUrl={portalUrl}
          ready={ready}
          signedIn={authState === "authenticated"}
          chooseServer={
            authState === "authenticated" ? (
              <Button
                variant="subtle"
                aria-expanded={choosing}
                onClick={() => setChoosing(!choosing)}
              >
                Choose a server
              </Button>
            ) : (
              <Button
                component="a"
                href={loginUrl}
                loading={loading}
                variant="subtle"
              >
                Sign in to check progress
              </Button>
            )
          }
        />
        {choosing && authState === "authenticated" ? (
          <ServerPicker
            guilds={guilds.map((guild) => ({
              ...guild,
              canManage: guild.canManage ?? false,
            }))}
            loading={servers.isLoading}
            selectedGuildId={verifiedServer?.id}
            onSelect={(id) => {
              void navigate({
                search: { serverId: id, historyId: undefined },
                replace: true,
              });
              setChoosing(false);
            }}
            emptyTitle="No servers available"
            emptyDescription="Check your Discord server access and try signing in again."
          />
        ) : null}
        {verifiedServer ? (
          <MeetingProgress
            key={String(actorKey) + ":" + verifiedServer.id}
            serverId={verifiedServer.id}
            historyId={historyId}
          />
        ) : null}
        <Button
          variant="subtle"
          component="a"
          href={buildInstallUrl({ ctaLocation: "join" })}
          data-testid="join-cta-discord"
          onClick={() => track("add_to_discord_clicked", { location: "join" })}
        >
          Add to another server
        </Button>
      </Stack>
    </Container>
  );
}
