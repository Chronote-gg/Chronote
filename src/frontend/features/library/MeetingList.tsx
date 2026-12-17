import { useRef, type MouseEvent, type ReactNode } from "react";
import {
  Badge,
  Box,
  Button,
  Center,
  Group,
  Loader,
  Stack,
  Text,
  ThemeIcon,
  UnstyledButton,
} from "@mantine/core";
import {
  IconChevronRight,
  IconFilter,
  IconServer,
  IconUsers,
} from "@tabler/icons-react";
import { uiControls } from "../../uiTokens";
import Surface from "../../components/Surface";
import { MeetingStatusBadge } from "../../components/MeetingStatusBadge";
import { MeetingCaptureNotice } from "../../components/MeetingCaptureNotice";
import type { MeetingListItem } from "../../pages/library/types";
import { formatDateTimeLabel } from "../../utils/meetingLibrary";
import classes from "./MeetingList.module.css";

type MeetingListProps = {
  items: MeetingListItem[];
  listLoading: boolean;
  listError: boolean;
  onSelect: (meetingId: string) => void;
  selectedMeetingId: string | null;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyActionLabel?: string;
  onEmptyAction?: () => void;
  emptyActionTestId?: string;
  footer?: ReactNode;
};

function MeetingListEmptyState({
  emptyTitle = "No meetings match these filters yet.",
  emptyDescription,
  emptyActionLabel,
  onEmptyAction,
  emptyActionTestId,
}: Pick<
  MeetingListProps,
  | "emptyTitle"
  | "emptyDescription"
  | "emptyActionLabel"
  | "onEmptyAction"
  | "emptyActionTestId"
>) {
  return (
    <Center py="xl">
      <Stack gap="xs" align="center">
        <ThemeIcon variant="light" color="gray">
          <IconFilter size={16} />
        </ThemeIcon>
        <Text c="dimmed">{emptyTitle}</Text>
        {emptyDescription ? (
          <Text c="dimmed" size="sm" ta="center">
            {emptyDescription}
          </Text>
        ) : null}
        {emptyActionLabel && onEmptyAction ? (
          <Button
            variant="light"
            color="brand"
            size="sm"
            onClick={onEmptyAction}
            data-testid={emptyActionTestId}
          >
            {emptyActionLabel}
          </Button>
        ) : null}
      </Stack>
    </Center>
  );
}

export function MeetingList({
  items,
  listLoading,
  listError,
  onSelect,
  selectedMeetingId,
  emptyTitle,
  emptyDescription,
  emptyActionLabel,
  onEmptyAction,
  emptyActionTestId,
  footer,
}: MeetingListProps) {
  const press = useRef<{ x: number; y: number } | null>(null);

  function openFromRow(event: MouseEvent<HTMLDivElement>, id: string) {
    const row = event.currentTarget;
    const button = row.querySelector<HTMLButtonElement>(
      `.${classes.openMeeting}`,
    );
    if (!button || !(event.target instanceof Element)) return;
    const control = event.target.closest(
      "a, button, input, select, textarea, [role=button]",
    );
    if (control && control !== button) return;

    // A drag can generate a click. An existing selection must not swallow the next tap.
    const start = press.current;
    press.current = null;
    if (
      event.detail &&
      start &&
      (event.clientX !== start.x || event.clientY !== start.y)
    ) {
      const selection = window.getSelection();
      if (
        selection &&
        !selection.isCollapsed &&
        selection.containsNode(row, true)
      )
        return;
    }
    // WebKit needs an explicit focus target for the drawer to return to.
    button.focus({ preventScroll: true });
    onSelect(id);
  }

  return (
    <Surface
      p={0}
      className={classes.list}
      style={{ position: "relative" }}
      data-testid="library-list"
    >
      {listLoading ? (
        <Center
          py="xl"
          style={{ minHeight: 240 }}
          data-testid="library-loading"
        >
          <Loader color="brand" />
        </Center>
      ) : listError ? (
        <Center py="xl">
          <Text c="dimmed">Unable to load meetings. Try again shortly.</Text>
        </Center>
      ) : items.length === 0 ? (
        <MeetingListEmptyState
          emptyTitle={emptyTitle}
          emptyDescription={emptyDescription}
          emptyActionLabel={emptyActionLabel}
          onEmptyAction={onEmptyAction}
          emptyActionTestId={emptyActionTestId}
        />
      ) : (
        <Stack gap={0}>
          {items.map((meetingItem) => (
            <Box
              key={meetingItem.id}
              px={{ base: "sm", md: "lg" }}
              py="sm"
              className={`${classes.row} ph-no-capture ph-mask`}
              data-selected={selectedMeetingId === meetingItem.id}
              data-testid="library-meeting-row"
              data-meeting-id={meetingItem.id}
              onMouseDown={(event) => {
                press.current = { x: event.clientX, y: event.clientY };
              }}
              onClick={(event) => openFromRow(event, meetingItem.id)}
            >
              <Stack gap={6}>
                <Group gap="xs" align="center" className={classes.heading}>
                  <span className={classes.title} aria-hidden="true">
                    {meetingItem.title}
                  </span>
                  <UnstyledButton
                    className={classes.openMeeting}
                    aria-haspopup="dialog"
                    aria-label={[
                      meetingItem.title,
                      meetingItem.serverName,
                      meetingItem.channelLabel,
                      formatDateTimeLabel(meetingItem.timestamp),
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  >
                    <IconChevronRight
                      aria-hidden="true"
                      style={uiControls.icon}
                      className={classes.chevron}
                    />
                  </UnstyledButton>
                  {meetingItem.archivedAt ? (
                    <Badge size="xs" variant="light" color="gray">
                      Archived
                    </Badge>
                  ) : null}
                  <MeetingStatusBadge status={meetingItem.status} />
                </Group>
                <MeetingCaptureNotice {...meetingItem} />
                <Text size="sm" c="dimmed">
                  {meetingItem.summary ||
                    (meetingItem.recovery?.disposition === "done"
                      ? "No summary available."
                      : "No summary yet.")}
                </Text>
                <Group gap="sm" align="center" style={{ rowGap: 4 }}>
                  <Group gap={4} align="center">
                    {meetingItem.recencyLabel ? (
                      <Badge size="xs" variant="light" color="brand">
                        {meetingItem.recencyLabel}
                      </Badge>
                    ) : null}
                    <Text size="xs" c="dimmed">
                      {meetingItem.dateLabel} | {meetingItem.durationLabel}
                    </Text>
                  </Group>
                  <Group gap={4} align="center">
                    <IconUsers size={14} />
                    <Text size="xs" c="dimmed">
                      {meetingItem.channelLabel}
                    </Text>
                  </Group>
                  {meetingItem.serverName ? (
                    <Group gap={4} align="center">
                      <IconServer size={14} />
                      <Text size="xs" c="dimmed">
                        {meetingItem.serverName}
                      </Text>
                    </Group>
                  ) : null}
                  {meetingItem.tags.length ? (
                    <Text size="xs" c="dimmed">
                      Tags: {meetingItem.tags.join(", ")}
                    </Text>
                  ) : null}
                </Group>
              </Stack>
            </Box>
          ))}
          {footer ? (
            <Box px={{ base: "md", md: "lg" }} py="md">
              {footer}
            </Box>
          ) : null}
        </Stack>
      )}
    </Surface>
  );
}
