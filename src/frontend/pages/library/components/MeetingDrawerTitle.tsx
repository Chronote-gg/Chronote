import { ActionIcon, Badge, Group, Text } from "@mantine/core";
import { IconPencil } from "@tabler/icons-react";
import { MEETING_STATUS } from "../../../../types/meetingLifecycle";
import type { LiveMeetingStatus } from "../../../../types/liveMeeting";
const renderDetailStatusBadge = (
  status?: LiveMeetingStatus,
  connecting = false,
) => {
  if (connecting) return null;
  switch (status) {
    case "unavailable":
      return (
        <Badge color="yellow" variant="light">
          Status unavailable
        </Badge>
      );
    case MEETING_STATUS.INTERRUPTED:
      return (
        <Badge color="yellow" variant="light">
          Interrupted
        </Badge>
      );
    case MEETING_STATUS.STARTING:
      return (
        <Badge color="blue" variant="light">
          Starting
        </Badge>
      );
    case MEETING_STATUS.FAILED:
      return (
        <Badge color="red" variant="light">
          Failed
        </Badge>
      );
    case MEETING_STATUS.IN_PROGRESS:
      return (
        <Badge color="red" variant="light">
          Live transcript
        </Badge>
      );
    case MEETING_STATUS.PROCESSING:
      return (
        <Badge color="yellow" variant="light">
          Processing
        </Badge>
      );
    default:
      return null;
  }
};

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
      {renderDetailStatusBadge(status, connecting)}
    </Group>
  );
}
