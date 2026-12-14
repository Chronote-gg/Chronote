import { Alert, Button, Group, Loader, Stack, Text } from "@mantine/core";

type Props = {
  message?: string;
  onRetry: () => void;
  onClose: () => void;
};

export function MeetingAccessRosterStatus({
  message,
  onRetry,
  onClose,
}: Props) {
  return (
    <Stack>
      {message ? (
        <Alert color="red" role="alert">
          {message}
        </Alert>
      ) : (
        <Group gap="xs" role="status">
          <Loader size="xs" />
          <Text size="sm">Loading meeting members…</Text>
        </Group>
      )}
      <Group justify="flex-end">
        <Button variant="default" data-autofocus onClick={onClose}>
          Cancel
        </Button>
        {message ? <Button onClick={onRetry}>Retry</Button> : null}
      </Group>
    </Stack>
  );
}
