import { Button, Group, Modal, Stack, Text, TextInput } from "@mantine/core";
import { IconLink, IconRefresh } from "@tabler/icons-react";

export type MeetingShareVisibility = "private" | "server";
export type MeetingShareModalProps = {
  opened: boolean;
  onClose: () => void;
  meetingTitle: string;
  sharingEnabled: boolean;
  visibility: MeetingShareVisibility;
  shareUrl: string;
  shareError: string | null;
  sharePending: boolean;
  onCopyLink: () => void;
  onSetVisibility: (visibility: MeetingShareVisibility) => void;
  onRotate: () => void;
  rotatePending: boolean;
};

export function MeetingShareModal({
  opened,
  onClose,
  meetingTitle,
  sharingEnabled,
  visibility,
  shareUrl,
  shareError,
  sharePending,
  onCopyLink,
  onSetVisibility,
  onRotate,
  rotatePending,
}: MeetingShareModalProps) {
  const shared = visibility === "server";
  return (
    <Modal opened={opened} onClose={onClose} title="Share meeting" centered>
      <Stack gap="md">
        <Text fw={600}>{meetingTitle}</Text>
        <Text size="sm">
          Recipients must sign in and already have access through the server
          portal. This link includes notes and any available transcript. Audio
          stays in the portal.
        </Text>
        <Text size="sm" c="dimmed">
          For someone selected on this meeting who can’t browse the portal, copy
          the meeting link from Access.
        </Text>
        {!sharingEnabled && (
          <Text size="sm">Sharing is disabled for this server.</Text>
        )}
        {sharingEnabled &&
          (shared ? (
            <Stack gap="xs">
              <TextInput
                readOnly
                label="Shared link"
                value={shareUrl}
                onFocus={(event) => event.currentTarget.select()}
              />
              <Group>
                <Button
                  leftSection={<IconLink size={16} />}
                  onClick={onCopyLink}
                >
                  Copy link
                </Button>
                <Button
                  variant="default"
                  leftSection={<IconRefresh size={16} />}
                  onClick={onRotate}
                  loading={rotatePending}
                  disabled={sharePending}
                >
                  Replace link
                </Button>
              </Group>
              <Text size="xs" c="dimmed">
                Replacing the link immediately disables the previous one.
              </Text>
            </Stack>
          ) : (
            <Button
              onClick={() => onSetVisibility("server")}
              loading={sharePending}
            >
              Create server link
            </Button>
          ))}
        {shared && (
          <Button
            variant="subtle"
            color="red"
            onClick={() => onSetVisibility("private")}
            loading={sharePending}
            disabled={rotatePending}
          >
            Stop sharing
          </Button>
        )}
        {shareError && (
          <Text role="alert" size="sm" c="red">
            {shareError}
          </Text>
        )}
      </Stack>
    </Modal>
  );
}
