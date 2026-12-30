import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { Button, Stack, Switch } from "@mantine/core";
import { IconFileText } from "@tabler/icons-react";
import MeetingTimeline from "../../../components/MeetingTimeline";
import { LiveMeetingDescription } from "../../../components/LiveMeetingDescription";
import Surface from "../../../components/Surface";
import type { useMeetingPlayback } from "../hooks/useMeetingPlayback";
import type { useMeetingDetail } from "../hooks/useMeetingDetail";
import MeetingFullScreenLayout, {
  MeetingFullScreenNotes,
  MeetingTranscriptSurface,
} from "./MeetingFullScreenLayout";
import { MobileMeetingSections } from "./MobileMeetingSections";
import MeetingTranscriptUnavailablePanel from "./MeetingTranscriptUnavailablePanel";

type Props = {
  mobile: boolean;
  fullScreen: boolean;
  transcriptAccessEnabled?: boolean;
  liveStreamEnabled: boolean;
  liveStream: ReturnType<typeof useMeetingDetail>["liveStream"];
  meetingId: string;
  transcript: Pick<
    ComponentProps<typeof MeetingTimeline>,
    "events" | "activeFilters" | "onFiltersChange" | "emptyLabel"
  > &
    ReturnType<typeof useMeetingPlayback>["timelineProps"];
  audioSection: ReactNode;
  summarySection: ReactNode;
  attendeesSection: ReactNode;
  onOpenFullScreen: () => void;
};
type ViewportTestIdProps = HTMLAttributes<HTMLDivElement> & {
  "data-testid": string;
};

const timelineViewportProps: ViewportTestIdProps = {
  "data-testid": "meeting-timeline-scroll-viewport",
};

function FullScreenCallout({ onOpen }: { onOpen: () => void }) {
  return (
    <Button
      variant="default"
      leftSection={<IconFileText size={16} />}
      onClick={onOpen}
      style={{ flexShrink: 0 }}
    >
      View transcript
    </Button>
  );
}

function useLiveTimeline(
  enabled: boolean,
  mobile: boolean,
  events: Props["transcript"]["events"],
) {
  // Following a live transcript on mobile moves the entire drawer.
  const [autoScrollOverride, setAutoScrollOverride] = useState<boolean>();
  const autoScroll = autoScrollOverride ?? !mobile;
  const viewportRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!enabled || !autoScroll || !viewport) return;
    if (mobile) {
      viewport.scrollIntoView({ block: "end" });
    } else {
      viewport.scrollTop = viewport.scrollHeight;
    }
  }, [enabled, autoScroll, events, mobile]);

  if (!enabled) return {};
  return {
    viewportRef,
    headerActions: (
      <Switch
        size="xs"
        label="Auto-scroll"
        checked={autoScroll}
        onChange={(event) => setAutoScrollOverride(event.currentTarget.checked)}
      />
    ),
  };
}

export function MeetingDetailContent({
  mobile,
  fullScreen,
  transcriptAccessEnabled,
  liveStreamEnabled,
  liveStream,
  meetingId,
  transcript,
  audioSection,
  summarySection,
  attendeesSection,
  onOpenFullScreen,
}: Props) {
  const liveTimeline = useLiveTimeline(
    liveStreamEnabled,
    mobile,
    transcript.events,
  );

  const transcriptUnavailableSection = <MeetingTranscriptUnavailablePanel />;
  const livePreview =
    liveStreamEnabled &&
    liveStream.status === "live" &&
    liveStream.meeting?.meetingId === meetingId
      ? liveStream.meeting?.liveDescription
      : undefined;
  const livePreviewSection = livePreview ? (
    <Surface p="md">
      <LiveMeetingDescription preview={livePreview} />
    </Surface>
  ) : null;
  const renderTranscript = (height?: number | string) => (
    <MeetingTimeline
      inlineAttachmentPreviews
      {...transcript}
      {...liveTimeline}
      height={height}
      title="Transcript"
      viewportProps={timelineViewportProps}
    />
  );

  const transcriptPanel = transcriptAccessEnabled ? (
    <MeetingTranscriptSurface contained={!mobile}>
      {renderTranscript(mobile ? undefined : "100%")}
    </MeetingTranscriptSurface>
  ) : (
    transcriptUnavailableSection
  );

  if (mobile) {
    return (
      <MobileMeetingSections
        notes={
          livePreviewSection ? (
            <Stack gap="md">
              {livePreviewSection}
              {summarySection}
            </Stack>
          ) : (
            summarySection
          )
        }
        audio={audioSection}
        transcript={transcriptPanel}
        attendees={attendeesSection}
      />
    );
  }

  if (fullScreen) {
    return (
      <MeetingFullScreenLayout
        left={
          <MeetingFullScreenNotes>
            {livePreviewSection}
            {summarySection}
            {audioSection}
            {attendeesSection}
          </MeetingFullScreenNotes>
        }
        right={transcriptPanel}
      />
    );
  }

  return (
    <Stack
      gap="xs"
      style={{ flex: 1, minHeight: 0, overflowY: "auto" }}
      data-testid="meeting-detail-compact-scroll"
    >
      {livePreviewSection}
      {liveStreamEnabled ? (
        <Surface p="md">{renderTranscript(420)}</Surface>
      ) : null}
      {summarySection}
      {audioSection}
      {!liveStreamEnabled &&
        (transcriptAccessEnabled ? (
          <FullScreenCallout onOpen={onOpenFullScreen} />
        ) : (
          transcriptUnavailableSection
        ))}
      {attendeesSection}
    </Stack>
  );
}
