import { Navigate, useParams } from "@tanstack/react-router";
import { Alert, Text } from "@mantine/core";
import { ProtectedSessionBoundary } from "../components/ProtectedSessionBoundary";
import { trpc } from "../services/trpc";

function LegacyMeetingLink() {
  const { guildId, meetingId } = useParams({
    from: "/live/$guildId/$meetingId",
  });
  const result = trpc.meetings.resolveLiveLink.useQuery({
    serverId: guildId,
    meetingId,
  });
  if (result.data) {
    return (
      <Navigate
        to="/portal/meetings/$serverId/$meetingId"
        params={{ serverId: guildId, meetingId: result.data.historyId }}
        replace
      />
    );
  }
  if (result.isError) {
    return (
      <Alert title="Meeting unavailable">
        Open the meeting from the Meetings list.
      </Alert>
    );
  }
  return <Text role="status">Opening meeting details…</Text>;
}

export default function LiveMeeting() {
  return (
    <ProtectedSessionBoundary>
      <LegacyMeetingLink />
    </ProtectedSessionBoundary>
  );
}
