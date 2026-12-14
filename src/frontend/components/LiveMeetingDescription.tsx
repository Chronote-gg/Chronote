import { Stack, Text, Title } from "@mantine/core";
import type { MeetingLiveDescription } from "../../types/liveMeeting";
import { formatDurationLabel } from "../utils/meetingLibrary";

export function LiveMeetingDescription({
  preview,
}: {
  preview: MeetingLiveDescription;
}) {
  return (
    <Stack gap={4} mb="md">
      <Title order={4}>Meeting so far</Title>
      <Text size="sm">{preview.sentence}</Text>
      <Text size="xs" c="dimmed">
        Based on speech through {formatDurationLabel(preview.throughSeconds)}
      </Text>
    </Stack>
  );
}
