import type { ReactNode } from "react";
import {
  ActionIcon,
  Badge,
  Button,
  Group,
  Menu,
  Stack,
  Text,
} from "@mantine/core";
import {
  IconArchive,
  IconArchiveOff,
  IconDots,
  IconDownload,
  IconFilter,
  IconLink,
  IconTrash,
} from "@tabler/icons-react";
import { MEETING_STATUS } from "../../../../types/meetingLifecycle";
import type { LiveMeetingStatus } from "../../../../types/liveMeeting";
import type { MeetingDetails } from "../../../utils/meetingLibrary";
import { formatDateTimeLabel } from "../../../utils/meetingLibrary";

type MeetingDetailHeaderProps = {
  meeting: MeetingDetails;
  displayStatus: LiveMeetingStatus;
  canManageSelectedGuild: boolean;
  canManageMeetingMetadata: boolean;
  endMeetingPreflightLoading: boolean;
  archivePending: boolean;
  deletePending: boolean;
  /** Why the server would refuse a delete right now, shown on the disabled action. */
  deleteRefusal: string | null;
  sharePending: boolean;
  shareDisabled: boolean;
  manageAccess?: ReactNode;
  fullScreen: boolean;
  mobile: boolean;
  onEndMeeting: () => void;
  onDownload: () => void;
  onShare: () => void;
  onArchiveToggle: () => void;
  onDelete: () => void;
  onToggleFullScreen: () => void;
};

export default function MeetingDetailHeader({
  meeting,
  displayStatus,
  canManageSelectedGuild,
  canManageMeetingMetadata,
  endMeetingPreflightLoading,
  archivePending,
  deletePending,
  deleteRefusal,
  sharePending,
  shareDisabled,
  manageAccess,
  fullScreen,
  mobile,
  onEndMeeting,
  onDownload,
  onShare,
  onArchiveToggle,
  onDelete,
  onToggleFullScreen,
}: MeetingDetailHeaderProps) {
  const actionPadding = mobile ? 8 : undefined;
  const archiveAction = meeting.archivedAt
    ? {
        Icon: IconArchiveOff,
        label: "Unarchive",
        testId: "meeting-unarchive",
      }
    : { Icon: IconArchive, label: "Archive", testId: "meeting-archive" };
  return (
    <Stack gap={4}>
      <Group
        justify="flex-end"
        align="center"
        wrap="wrap"
        gap={mobile ? 4 : "md"}
      >
        {displayStatus === MEETING_STATUS.IN_PROGRESS &&
        canManageSelectedGuild ? (
          <Button
            px={actionPadding}
            color="red"
            variant="light"
            loading={endMeetingPreflightLoading}
            onClick={onEndMeeting}
          >
            End meeting
          </Button>
        ) : null}
        <Button
          variant="light"
          px={actionPadding}
          leftSection={<IconDownload size={16} />}
          onClick={onDownload}
          data-testid="meeting-download"
        >
          Download
        </Button>
        <Button
          variant="light"
          px={actionPadding}
          leftSection={<IconLink size={16} />}
          onClick={onShare}
          disabled={sharePending || shareDisabled}
          data-testid="meeting-share"
        >
          Share
        </Button>
        {manageAccess}
        {canManageMeetingMetadata ? (
          <>
            <Button
              px={actionPadding}
              variant="subtle"
              leftSection={<archiveAction.Icon size={16} />}
              onClick={onArchiveToggle}
              loading={archivePending}
              data-testid={archiveAction.testId}
            >
              {archiveAction.label}
            </Button>
            <Menu position="bottom-end" withinPortal>
              <Menu.Target>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size="lg"
                  loading={deletePending}
                  aria-label="More meeting actions"
                  data-testid="meeting-more-actions"
                >
                  <IconDots size={18} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  color="red"
                  leftSection={<IconTrash size={16} />}
                  onClick={onDelete}
                  disabled={deleteRefusal !== null}
                  data-testid="meeting-delete"
                >
                  Delete permanently
                  {deleteRefusal ? (
                    <Text size="xs" c="dimmed" maw={240}>
                      {deleteRefusal}
                    </Text>
                  ) : null}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </>
        ) : null}
        {!mobile ? (
          <Button
            variant={fullScreen ? "outline" : "light"}
            leftSection={<IconFilter size={16} />}
            onClick={onToggleFullScreen}
            data-testid="meeting-fullscreen-toggle"
          >
            {fullScreen ? "Exit fullscreen" : "Open fullscreen"}
          </Button>
        ) : null}
      </Group>
      <Text size="sm" c="dimmed">
        {meeting.dateLabel} | {meeting.durationLabel} | {meeting.channel}
      </Text>
      {meeting.archivedAt ? (
        <Text size="xs" c="dimmed">
          Archived on {formatDateTimeLabel(meeting.archivedAt)}
        </Text>
      ) : null}
      <Group gap="xs" wrap="wrap">
        {meeting.tags.map((tag) => (
          <Badge key={tag} variant="light" color="gray">
            {tag}
          </Badge>
        ))}
      </Group>
    </Stack>
  );
}
