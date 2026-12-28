import { useEffect, useRef, useState } from "react";
import { MeetingCaptureNotice } from "../../components/MeetingCaptureNotice";
import type { MeetingCapturePresentation } from "../../../utils/meetingCaptureNotice";
import { Stack, Text } from "@mantine/core";
import PageHeader from "../../components/PageHeader";
import AuthBanner from "../../components/AuthBanner";
import { PublicShareLayout } from "../../layouts/PublicShareLayout";
import Surface from "../../components/Surface";
import MeetingTimeline from "../../components/MeetingTimeline";
import MarkdownBody from "../../components/MarkdownBody";
import type {
  MeetingEvent,
  MeetingEventType,
} from "../../../types/meetingTimeline";

type PublicMeeting = MeetingCapturePresentation & {
  title: string;
  summarySentence?: string;
  summaryLabel?: string;
  timestamp: string;
  duration: number;
  tags: string[];
  notes: string;
  transcript: string;
  transcriptAccessEnabled?: boolean;
  archivedAt?: string;
  attendees: string[];
  events: MeetingEvent[];
};

type PublicMeetingViewProps = {
  eventId?: string;
  meeting: PublicMeeting | null;
  share: { sharedByTag?: string; visibility: "server" | "public" } | null;
  isLoading: boolean;
  hasError: boolean;
  needsAuthHint: boolean;
};

const formatDuration = (seconds: number) => {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours > 0) {
    return `${hours}h ${remainingMinutes}m`;
  }
  return `${minutes}m`;
};

export function PublicMeetingBody({
  eventId,
  meeting,
  share,
  isLoading,
  hasError,
  needsAuthHint,
}: PublicMeetingViewProps) {
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!eventId || !viewport.current) return;
    const target = Array.from(
      viewport.current.querySelectorAll<HTMLElement>("[data-event-id]"),
    ).find((node) => node.dataset.eventId === eventId);
    target?.scrollIntoView({ block: "center" });
  }, [eventId, meeting?.timestamp]);
  const [activeFilters, setActiveFilters] = useState<MeetingEventType[]>([]);

  useEffect(() => {
    // Always show all filters on load.
    setActiveFilters([]);
  }, [meeting?.title]);

  if (isLoading) {
    return (
      <Text size="sm" c="dimmed">
        Loading shared meeting...
      </Text>
    );
  }

  if (hasError || !meeting) {
    return (
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          This shared meeting is unavailable.
        </Text>
        {needsAuthHint ? (
          <AuthBanner message="Sign in with Discord to check your access to this meeting." />
        ) : null}
      </Stack>
    );
  }

  return (
    <Stack gap="lg">
      <PageHeader
        title={meeting.title}
        description={`${new Date(meeting.timestamp).toLocaleString()} | ${meeting.capture?.kind === "interrupted" && !meeting.capture.endedAt ? "Unknown duration" : formatDuration(meeting.duration)}`}
      />

      {share?.sharedByTag ? (
        <Text size="sm" c="dimmed">
          Shared by {share.sharedByTag}
        </Text>
      ) : null}

      <PublicMeetingNotes meeting={meeting} />

      {meeting.transcriptAccessEnabled !== false ? (
        <Surface p="lg">
          <Stack gap="xs">
            <Text fw={600}>Transcript</Text>
            <MeetingTimeline
              viewportRef={viewport}
              events={meeting.events}
              activeFilters={activeFilters}
              onFiltersChange={setActiveFilters}
              height={Math.min(520, Math.max(140, meeting.events.length * 80))}
              title="Timeline"
              emptyLabel="Transcript is empty."
            />
          </Stack>
        </Surface>
      ) : null}

      <Surface p="lg">
        <Stack gap="xs">
          <Text fw={600}>Attendees</Text>
          <Text size="sm" c="dimmed">
            {meeting.attendees.join(", ")}
          </Text>
        </Stack>
      </Surface>
    </Stack>
  );
}

export function PublicMeetingView(props: PublicMeetingViewProps) {
  return (
    <PublicShareLayout isLoading={props.isLoading}>
      <PublicMeetingBody {...props} />
    </PublicShareLayout>
  );
}

export type { PublicMeetingViewProps };

export function PublicMeetingNotes({
  meeting,
}: {
  meeting: Pick<PublicMeeting, "notes"> & MeetingCapturePresentation;
}) {
  return (
    <Surface p="lg">
      <Stack gap="xs">
        <Text fw={600}>Notes</Text>
        <MeetingCaptureNotice {...meeting} />
        <MarkdownBody content={meeting.notes} />
      </Stack>
    </Surface>
  );
}
