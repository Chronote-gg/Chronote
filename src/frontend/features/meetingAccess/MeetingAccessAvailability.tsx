import { Button, Group, Stack, Text } from "@mantine/core";
import { IconLock } from "@tabler/icons-react";

type Props = {
  manageable?: boolean;
  errorCode?: string;
  checking: boolean;
  onRetry: () => void;
};

function availabilityMessage(manageable?: boolean, errorCode?: string) {
  if (errorCode === "TOO_MANY_REQUESTS")
    return "Discord is rate limiting access checks. Try again shortly.";
  if (!errorCode && manageable === false)
    return "Meeting delivery is still in progress. Try again shortly.";
}

export function MeetingAccessAvailability({
  manageable,
  errorCode,
  checking,
  onRetry,
}: Props) {
  const message = availabilityMessage(manageable, errorCode);
  if (!message) return null;

  return (
    <Stack gap={4} align="flex-end">
      <Group wrap="wrap" gap="xs" justify="flex-end">
        <Button variant="light" leftSection={<IconLock size={16} />} disabled>
          Manage access
        </Button>
        <Button variant="subtle" loading={checking} onClick={onRetry}>
          Retry access check
        </Button>
      </Group>
      <Text size="xs" c="dimmed" role="status" ta="end">
        {message}
      </Text>
    </Stack>
  );
}
