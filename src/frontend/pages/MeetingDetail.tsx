import { Navigate, useParams, useSearch } from "@tanstack/react-router";
import {
  Anchor,
  Badge,
  Button,
  Container,
  Group,
  Loader,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { useAuth } from "../contexts/AuthContext";
import { trpc } from "../services/trpc";
import { meetingBrowseSearchSchema } from "../utils/meetingBrowseSearch";
import { PublicMeetingBody } from "../features/meetingShares/PublicMeetingView";
import { MeetingAudioPanel } from "./library/components/MeetingAudioPanel";

export default function MeetingDetail() {
  const { serverId, meetingId } = useParams({
    from: "/portal/meetings/$serverId/$meetingId",
  });
  const search = useSearch({ from: "/portal/meetings/$serverId/$meetingId" });
  const { logoutUrl, protectedQueriesReady } = useAuth();
  const query = trpc.meetings.openLink.useQuery(
    { serverId, meetingId },
    {
      enabled: protectedQueriesReady,
      retry: false,
      gcTime: 0,
      refetchOnMount: "always",
      refetchOnWindowFocus: "always",
      refetchInterval: 30_000,
    },
  );
  const link =
    protectedQueriesReady && !query.error && query.isFetchedAfterMount
      ? query.data
      : undefined;

  if (link?.accessScope === "server") {
    return (
      <Navigate
        to="/portal/meetings"
        replace
        search={meetingBrowseSearchSchema.parse({
          ...search,
          meetingServerId: serverId,
          meetingId,
        })}
      />
    );
  }
  const meeting = link?.meeting;
  return (
    <Container component="main" size="md" py="xl" data-testid="meeting-link">
      <Stack gap="lg">
        <Group justify="space-between">
          <Text fw={700}>Chronote</Text>
          <Anchor href={logoutUrl} size="sm">
            Switch Discord account
          </Anchor>
        </Group>
        {meeting ? (
          <>
            <Group>
              <Badge variant="light">Direct link only</Badge>
              <Text size="sm" c="dimmed">
                You can open this meeting without browsing the server.
              </Text>
            </Group>
            <PublicMeetingBody
              key={meetingId}
              eventId={search.eventId}
              meeting={meeting}
              share={null}
              isLoading={false}
              hasError={false}
              needsAuthHint={false}
            />
            {meeting.audioUrl ? (
              <MeetingAudioPanel
                audioUrl={meeting.audioUrl}
                accessEnabled={meeting.audioAccessEnabled}
              />
            ) : null}
          </>
        ) : query.isFetching ? (
          <Loader aria-label="Checking meeting access" />
        ) : (
          <Stack align="flex-start">
            <Title order={1} size="h2">
              Meeting unavailable
            </Title>
            <Text>
              Check that you’re signed in with the Discord account that has
              access and still belong to the server.
            </Text>
            <Button onClick={() => void query.refetch()}>Check again</Button>
          </Stack>
        )}
      </Stack>
    </Container>
  );
}
