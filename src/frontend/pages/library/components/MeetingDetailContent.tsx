import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { ScrollArea, Stack, Switch } from "@mantine/core";
import MeetingTimeline from "../../../components/MeetingTimeline";
import { LiveMeetingDescription } from "../../../components/LiveMeetingDescription";
import Surface from "../../../components/Surface";
import { uiSpacing } from "../../../uiTokens";
import type { useMeetingDetail } from "../hooks/useMeetingDetail";
import MeetingFullScreenLayout from "./MeetingFullScreenLayout";
import MeetingTranscriptUnavailablePanel from "./MeetingTranscriptUnavailablePanel";

type Props = {
  fullScreen: boolean;
  transcriptAccessEnabled?: boolean;
  liveStreamEnabled: boolean;
  liveStream: ReturnType<typeof useMeetingDetail>["liveStream"];
  meetingId: string;
  transcript: Pick<
    ComponentProps<typeof MeetingTimeline>,
    | "events"
    | "activeFilters"
    | "onFiltersChange"
    | "emptyLabel"
    | "playbackEventIds"
    | "onPlayFrom"
  >;
  audioSection: ReactNode;
  summarySection: ReactNode;
  attendeesSection: ReactNode;
  fullScreenCallout: ReactNode;
};
type ViewportTestIdProps = HTMLAttributes<HTMLDivElement> & {
  "data-testid": string;
};

const timelineViewportProps: ViewportTestIdProps = {
  "data-testid": "meeting-timeline-scroll-viewport",
};

export function MeetingDetailContent({
  fullScreen,
  transcriptAccessEnabled,
  liveStreamEnabled,
  liveStream,
  meetingId,
  transcript,
  audioSection,
  summarySection,
  attendeesSection,
  fullScreenCallout,
}: Props) {
  const [autoScroll, setAutoScroll] = useState(true);
  const liveTimelineViewport = useRef<HTMLDivElement>(null);
  const { events } = transcript;
  useEffect(() => {
    const viewport = liveTimelineViewport.current;
    if (liveStreamEnabled && autoScroll && viewport) {
      viewport.scrollTop = viewport.scrollHeight;
    }
  }, [liveStreamEnabled, autoScroll, events]);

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
  const renderTranscript = (height: number | string) => (
    <MeetingTimeline
      inlineAttachmentPreviews
      {...transcript}
      height={height}
      title="Transcript"
      viewportRef={liveStreamEnabled ? liveTimelineViewport : undefined}
      viewportProps={timelineViewportProps}
      headerActions={
        liveStreamEnabled ? (
          <Switch
            size="xs"
            label="Auto-scroll"
            checked={autoScroll}
            onChange={(event) => setAutoScroll(event.currentTarget.checked)}
          />
        ) : undefined
      }
    />
  );

  return fullScreen ? (
    <MeetingFullScreenLayout
      left={
        <ScrollArea
          style={{ flex: 1, minHeight: 0 }}
          offsetScrollbars
          type="always"
          scrollbarSize={10}
          data-visual-scroll
          data-testid="meeting-detail-left-scroll"
          styles={{
            viewport: {
              paddingRight: `var(--mantine-spacing-${uiSpacing.scrollAreaGutter})`,
            },
          }}
        >
          <Stack gap="md">
            {livePreviewSection}
            {audioSection}
            {summarySection}
            {attendeesSection}
          </Stack>
        </ScrollArea>
      }
      right={
        transcriptAccessEnabled ? (
          <Stack gap="sm" style={{ flex: 1, minHeight: 0 }}>
            <Surface
              p="md"
              style={{
                flex: 1,
                minHeight: 0,
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
              }}
            >
              {renderTranscript("100%")}
            </Surface>
          </Stack>
        ) : (
          transcriptUnavailableSection
        )
      }
    />
  ) : (
    <Stack
      gap="md"
      style={{ flex: 1, minHeight: 0, overflowY: "auto" }}
      data-testid="meeting-detail-compact-scroll"
    >
      {livePreviewSection}
      {liveStreamEnabled ? (
        <Surface p="md">{renderTranscript(420)}</Surface>
      ) : null}
      {audioSection}
      {summarySection}
      {attendeesSection}
      {!liveStreamEnabled ? fullScreenCallout : null}
    </Stack>
  );
}
