import { ActionIcon, Badge, Group, Text } from "@mantine/core";
import { IconPencil } from "@tabler/icons-react";
import type { LiveMeetingStatus } from "../../../../types/liveMeeting";
import { MeetingStatusBadge } from "../../../components/MeetingStatusBadge";

type Props = {
  title?: string;
  archivedAt?: string | null;
  canRename: boolean;
  status: LiveMeetingStatus;
  connecting: boolean;
  onRename: () => void;
};

export function MeetingDrawerTitle({
  title,
  archivedAt,
  canRename,
  status,
  connecting,
  onRename,
}: Props) {
  if (title === undefined)
    return (
      <Text fw={600} size="lg">
        Meeting details
      </Text>
    );

  return (
    <Group gap="xs" align="center" wrap="wrap">
      <Text fw={600} size="lg">
        {title}
      </Text>
      {canRename ? (
        <ActionIcon
          variant="subtle"
          aria-label="Rename meeting"
          onClick={onRename}
        >
          <IconPencil size={16} />
        </ActionIcon>
      ) : null}
      {archivedAt ? (
        <Badge size="sm" variant="light" color="gray">
          Archived
        </Badge>
      ) : null}
      {connecting ? null : (
        <MeetingStatusBadge status={status} liveLabel="Live transcript" />
      )}
    </Group>
  );
}
