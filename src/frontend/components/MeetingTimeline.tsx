import {
  Fragment,
  useMemo,
  type ComponentType,
  type ComponentProps,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ActionIcon,
  Avatar,
  Badge,
  Box,
  Button,
  Center,
  Checkbox,
  Group,
  Popover,
  ScrollArea,
  Stack,
  Text,
  ThemeIcon,
  Tooltip,
  UnstyledButton,
  useComputedColorScheme,
  useMantineTheme,
} from "@mantine/core";
import {
  IconFilter,
  IconMessageCircle,
  IconMicrophone,
  IconPlayerPause,
  IconPlayerPlay,
  IconSpeakerphone,
  IconSparkles,
  IconUsers,
} from "@tabler/icons-react";
import type {
  MeetingEvent,
  MeetingEventType,
} from "../../types/meetingTimeline";
import type { MeetingChapter } from "../../types/meetingChapters";
import { formatElapsedSeconds } from "../../utils/time";
import { groupTranscriptChapters } from "../utils/groupTranscriptChapters";
import {
  ChapterPlaybackButton,
  type ChapterPlayback,
} from "./ChapterPlaybackButton";
import { uiSpacing, uiControls } from "../uiTokens";
import { MeetingTimelineAttachment } from "./MeetingTimelineAttachment";
import classes from "./MeetingTimeline.module.css";

const MEETING_TIMELINE_FILTERS: Array<{
  value: MeetingEventType;
  label: string;
}> = [
  { value: "voice", label: "Voice" },
  { value: "chat", label: "Chat" },
  { value: "tts", label: "Spoken chat" },
  { value: "presence", label: "Joins and leaves" },
  { value: "bot", label: "Chronote events" },
];

const EVENT_META: Record<
  MeetingEventType,
  {
    color: string;
    label: string;
    icon: ComponentType<{ size?: number }>;
  }
> = {
  voice: { color: "brand", label: "Voice", icon: IconMicrophone },
  chat: { color: "cyan", label: "Chat", icon: IconMessageCircle },
  tts: { color: "teal", label: "Spoken chat", icon: IconSpeakerphone },
  presence: { color: "gray", label: "Join/leave", icon: IconUsers },
  bot: { color: "violet", label: "Chronote", icon: IconSparkles },
};

function playbackAction(
  event: MeetingEvent,
  onPlayFrom?: (seconds: number) => void,
) {
  const offset = event.offsetSeconds;
  return onPlayFrom &&
    event.type === "voice" &&
    offset !== undefined &&
    Number.isFinite(offset) &&
    offset >= 0
    ? () => onPlayFrom(offset)
    : undefined;
}

function TimelinePlaybackButton({
  event,
  playFrom,
  pause,
}: {
  event: MeetingEvent;
  playFrom: () => void;
  pause?: () => void;
}) {
  const label = pause ? "Pause" : "Play from here";
  const Icon = pause ? IconPlayerPause : IconPlayerPlay;
  return (
    <Tooltip label={label} events={{ hover: true, focus: true, touch: false }}>
      <ActionIcon
        className={pause ? undefined : classes.play}
        variant="subtle"
        color="brand"
        size="lg"
        aria-label={`${label}, ${event.speaker ?? "Voice"} at ${event.time}`}
        onClick={pause ?? playFrom}
      >
        <Icon style={uiControls.icon} aria-hidden="true" />
      </ActionIcon>
    </Tooltip>
  );
}

function TranscriptChapterHeaders({
  chapters,
  playback,
  recordingStart,
}: {
  chapters?: MeetingChapter[];
  playback?: ChapterPlayback;
  recordingStart: number;
}) {
  if (!playback) return null;
  return chapters?.map((chapter) => (
    <Group
      key={chapter.seconds}
      wrap="nowrap"
      gap="xs"
      px="sm"
      py={4}
      className={classes.chapter}
    >
      <Text component="h3" size="sm" fw={700} style={{ flex: 1, minWidth: 0 }}>
        <UnstyledButton
          id={playback.anchorId(chapter.seconds)}
          className={classes.chapterJump}
          onClick={() => playback.jump(chapter.seconds)}
        >
          {chapter.title}
        </UnstyledButton>
      </Text>
      <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
        {recordingStart > 0 ? "Audio " : null}
        {formatElapsedSeconds(chapter.seconds)}
      </Text>
      <ChapterPlaybackButton chapter={chapter} playback={playback} />
    </Group>
  ));
}

function timelineFilterState(
  events: MeetingEvent[],
  activeFilters: MeetingEventType[],
  showFilters: boolean,
) {
  const showAllImplicitly = activeFilters.length === 0;
  const isFiltered =
    showFilters &&
    !showAllImplicitly &&
    activeFilters.length < MEETING_TIMELINE_FILTERS.length;
  const visibleEvents = isFiltered
    ? events.filter((event) => activeFilters.includes(event.type))
    : events;
  const selectedLabel = MEETING_TIMELINE_FILTERS.find(
    ({ value }) => activeFilters.length === 1 && value === activeFilters[0],
  )?.label;
  const filterLabel = isFiltered
    ? selectedLabel
      ? `Filters · ${selectedLabel}`
      : `Filters (${activeFilters.length}/${MEETING_TIMELINE_FILTERS.length})`
    : "Filters";

  return { showAllImplicitly, isFiltered, visibleEvents, filterLabel };
}

function TimelineEventContent({
  event,
  inlinePreviews,
}: {
  event: MeetingEvent;
  inlinePreviews: boolean;
}) {
  return (
    <Stack gap={4}>
      {!event.attachmentOnly && event.text ? (
        <Text size="sm" c="dimmed">
          {event.text}
        </Text>
      ) : null}
      {event.attachments && event.attachments.length > 0 ? (
        <Stack gap="xs" align="flex-start">
          {event.attachments.map((attachment) => (
            <MeetingTimelineAttachment
              key={attachment.id}
              attachment={attachment}
              inlinePreview={inlinePreviews}
            />
          ))}
        </Stack>
      ) : null}
    </Stack>
  );
}

type MeetingTimelineProps = {
  events: MeetingEvent[];
  activeFilters: MeetingEventType[];
  onFiltersChange?: (filters: MeetingEventType[]) => void;
  height?: number | string;
  emptyLabel: string;
  title?: string;
  headerActions?: ReactNode;
  showFilters?: boolean;
  inlineAttachmentPreviews?: boolean;
  onPlayFrom?: (seconds: number) => void;
  onPause?: () => void;
  playbackEventIds?: readonly string[];
  chapters?: MeetingChapter[];
  chapterPlayback?: ChapterPlayback;
  recordingStart?: number;
  viewportRef?: RefObject<HTMLDivElement | null>;
  viewportProps?: HTMLAttributes<HTMLDivElement>;
};

export default function MeetingTimeline({
  events,
  activeFilters,
  onFiltersChange,
  height,
  emptyLabel,
  title = "Timeline",
  headerActions,
  showFilters = true,
  inlineAttachmentPreviews = false,
  onPlayFrom,
  onPause,
  playbackEventIds,
  chapters = [],
  chapterPlayback,
  recordingStart = 0,
  viewportRef,
  viewportProps,
}: MeetingTimelineProps) {
  const theme = useMantineTheme();
  const scheme = useComputedColorScheme("dark");
  const isDark = scheme === "dark";
  const isFillHeight = height === "100%";
  const { showAllImplicitly, isFiltered, visibleEvents, filterLabel } = useMemo(
    () => timelineFilterState(events, activeFilters, showFilters),
    [events, activeFilters, showFilters],
  );
  const chapterGroups = useMemo(
    () => groupTranscriptChapters(chapters, visibleEvents, recordingStart),
    [chapters, visibleEvents, recordingStart],
  );
  const scrollAreaProps = isFillHeight
    ? { style: { flex: 1, minHeight: 0 } }
    : { h: height };

  return (
    <Stack
      gap="sm"
      style={
        isFillHeight ? { minHeight: 0, flex: 1, height: "100%" } : undefined
      }
    >
      <Group justify="space-between" align="center" wrap="wrap">
        <Text fw={600}>{title}</Text>
        <Group gap="xs" align="center" wrap="wrap">
          {headerActions}
          {showFilters && onFiltersChange ? (
            <Popover
              position="bottom-end"
              width={240}
              shadow="md"
              trapFocus
              returnFocus
            >
              <Popover.Target>
                <Button
                  size="sm"
                  mih={uiControls.touch}
                  variant={isFiltered ? "light" : "default"}
                  leftSection={<IconFilter size={16} aria-hidden="true" />}
                >
                  {filterLabel}
                </Button>
              </Popover.Target>
              <Popover.Dropdown
                p="xs"
                maw="calc(100vw - 24px)"
                data-mantine-stop-propagation="true"
              >
                <Group justify="space-between" gap="xs" pl="xs">
                  <Text size="sm" fw={600}>
                    Event types
                  </Text>
                  <Button
                    size="compact-sm"
                    mih={uiControls.touch}
                    variant="subtle"
                    onClick={() => onFiltersChange([])}
                    data-mantine-stop-propagation="true"
                  >
                    Show all
                  </Button>
                </Group>
                {MEETING_TIMELINE_FILTERS.map(({ value, label }, index) => (
                  <Checkbox
                    key={value}
                    label={label}
                    checked={activeFilters.includes(value)}
                    onChange={(event) =>
                      onFiltersChange(
                        event.currentTarget.checked
                          ? [...activeFilters, value]
                          : activeFilters.filter((filter) => filter !== value),
                      )
                    }
                    data-autofocus={index === 0 || undefined}
                    data-mantine-stop-propagation="true"
                    styles={{
                      body: {
                        alignItems: "center",
                        paddingInlineStart: "var(--mantine-spacing-xs)",
                      },
                      labelWrapper: { flex: 1 },
                      label: {
                        display: "flex",
                        alignItems: "center",
                        minHeight: uiControls.touch,
                        cursor: "pointer",
                      },
                      icon: showAllImplicitly
                        ? {
                            opacity: 0.5,
                            transform: "none",
                            color: "var(--mantine-color-text)",
                          }
                        : undefined,
                    }}
                  />
                ))}
              </Popover.Dropdown>
            </Popover>
          ) : null}
        </Group>
      </Group>
      <TimelineBody
        height={height}
        scrollAreaProps={scrollAreaProps}
        viewportRef={viewportRef}
        viewportProps={viewportProps}
      >
        {visibleEvents.length === 0 ? (
          <Center py="xl">
            <Text size="sm" c="dimmed">
              {isFiltered && events.length > 0
                ? "No events match these filters."
                : emptyLabel}
            </Text>
          </Center>
        ) : (
          <Stack gap={0}>
            {visibleEvents.map((event, index) => {
              const safeId = event.id.replace(/[^\w-]/g, "");
              const anchorId = `timeline-${safeId || index}`;
              const meta = EVENT_META[event.type];
              const Icon = meta.icon;
              const showMetaLabel = Boolean(event.speaker);
              const playFrom = playbackAction(event, onPlayFrom);
              const isPlaying = playbackEventIds?.includes(event.id);
              return (
                <Fragment key={event.id}>
                  <TranscriptChapterHeaders
                    chapters={chapterGroups.get(event)}
                    playback={chapterPlayback}
                    recordingStart={recordingStart}
                  />
                  <Box
                    className={classes.row}
                    id={anchorId}
                    data-event-id={event.id}
                    aria-current={isPlaying || undefined}
                    data-timeline-anchor={anchorId}
                    px="sm"
                    py="sm"
                    style={{
                      borderBottom: `1px solid ${
                        isDark ? theme.colors.dark[5] : theme.colors.gray[2]
                      }`,
                    }}
                  >
                    <Group gap="sm" align="flex-start" wrap="nowrap">
                      {event.type !== "bot" && event.speaker ? (
                        <Avatar
                          className={classes.avatar}
                          name={event.speaker}
                          src={event.avatarUrl}
                          alt=""
                          size={32}
                          color="initials"
                        />
                      ) : (
                        <ThemeIcon variant="light" color={meta.color} size={32}>
                          <Icon size={16} />
                        </ThemeIcon>
                      )}
                      <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
                        <Group gap="xs" align="baseline" wrap="wrap">
                          <Text fw={700} size="sm">
                            {event.speaker ?? meta.label}
                          </Text>
                          <Text size="xs" c="dimmed">
                            {event.time}
                          </Text>
                          {event.type === "chat" ? (
                            <Badge
                              color="cyan"
                              size="sm"
                              variant="light"
                              tt="none"
                            >
                              Chat
                            </Badge>
                          ) : showMetaLabel ? (
                            <Text size="xs" c="dimmed">
                              • {meta.label}
                            </Text>
                          ) : null}
                        </Group>
                        <TimelineEventContent
                          event={event}
                          inlinePreviews={inlineAttachmentPreviews}
                        />
                      </Stack>
                      {playFrom ? (
                        <TimelinePlaybackButton
                          event={event}
                          playFrom={playFrom}
                          pause={isPlaying ? onPause : undefined}
                        />
                      ) : null}
                    </Group>
                  </Box>
                </Fragment>
              );
            })}
          </Stack>
        )}
        <TranscriptChapterHeaders
          chapters={chapterGroups.get(undefined)}
          playback={chapterPlayback}
          recordingStart={recordingStart}
        />
      </TimelineBody>
    </Stack>
  );
}

function TimelineBody({
  height,
  scrollAreaProps,
  viewportRef,
  viewportProps,
  children,
}: Pick<MeetingTimelineProps, "height" | "viewportRef" | "viewportProps"> & {
  scrollAreaProps: ComponentProps<typeof ScrollArea>;
  children: ReactNode;
}) {
  if (height === undefined)
    return (
      <Box ref={viewportRef} {...viewportProps}>
        {children}
      </Box>
    );
  return (
    <ScrollArea
      {...scrollAreaProps}
      type="always"
      offsetScrollbars
      scrollbarSize={10}
      viewportRef={viewportRef}
      viewportProps={viewportProps}
      data-visual-scroll
      styles={{
        viewport: {
          paddingRight: `var(--mantine-spacing-${uiSpacing.scrollAreaGutter})`,
        },
      }}
    >
      {children}
    </ScrollArea>
  );
}
