import { useState } from "react";
import {
  Button,
  Group,
  List,
  Modal,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";

export const DELETE_CONFIRMATION_WORD = "DELETE";

type MeetingDeleteModalProps = {
  opened: boolean;
  pending: boolean;
  onClose: () => void;
  onConfirm: () => void;
};

// Lives inside the Modal so the typed word resets whenever the modal closes.
function MeetingDeleteConfirmation({
  pending,
  onClose,
  onConfirm,
}: Omit<MeetingDeleteModalProps, "opened">) {
  const [typed, setTyped] = useState("");
  return (
    <Stack gap="md">
      <Text size="sm">This permanently removes, for everyone:</Text>
      <List size="sm" spacing={4}>
        <List.Item>the audio recording</List.Item>
        <List.Item>the transcript and chat log</List.Item>
        <List.Item>the notes, summary and meeting name</List.Item>
        <List.Item>the meeting&apos;s posts in Discord</List.Item>
        <List.Item>share links and feedback for this meeting</List.Item>
      </List>
      <Text size="sm" c="dimmed">
        This cannot be undone. A record that a meeting took place, with its date
        and length, is kept so usage limits stay accurate.
      </Text>
      <TextInput
        label={`Type ${DELETE_CONFIRMATION_WORD} to confirm`}
        value={typed}
        onChange={(event) => setTyped(event.currentTarget.value)}
        disabled={pending}
        autoComplete="off"
        data-testid="meeting-delete-confirm-input"
      />
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose} disabled={pending}>
          Cancel
        </Button>
        <Button
          color="red"
          onClick={onConfirm}
          loading={pending}
          disabled={typed !== DELETE_CONFIRMATION_WORD}
          data-testid="meeting-delete-confirm"
        >
          Delete permanently
        </Button>
      </Group>
    </Stack>
  );
}

export default function MeetingDeleteModal({
  opened,
  ...props
}: MeetingDeleteModalProps) {
  return (
    <Modal
      opened={opened}
      onClose={props.onClose}
      title="Delete meeting permanently"
      centered
    >
      <MeetingDeleteConfirmation {...props} />
    </Modal>
  );
}
