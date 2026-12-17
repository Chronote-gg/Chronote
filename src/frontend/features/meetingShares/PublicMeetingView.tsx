import { useEffect, useRef, useState } from "react";
import { MeetingCaptureNotice } from "../../components/MeetingCaptureNotice";
import type { MeetingCapturePresentation } from "../../../utils/meetingCaptureNotice";
import {
  AppShell,
  Box,
  Container,
  LoadingOverlay,
  Stack,
  Text,
  useComputedColorScheme,
  useMantineTheme,
} from "@mantine/core";
import type { MantineTheme } from "@mantine/core";
import PageHeader from "../../components/PageHeader";
import AuthBanner from "../../components/AuthBanner";
import SiteFooter from "../../components/SiteFooter";
import SiteHeader from "../../components/SiteHeader";
import Surface from "../../components/Surface";
import MeetingTimeline from "../../components/MeetingTimeline";
import MarkdownBody from "../../components/MarkdownBody";
import { useVisualMode } from "../../hooks/useVisualMode";
import { useSharePageMeta } from "../../hooks/useSharePageMeta";
import type {
  MeetingEvent,
  MeetingEventType,
} from "../../../types/meetingTimeline";
import {
  appBackground,
  pagePaddingX,
  portalBackground,
  shellBorder,
  shellHeaderBackground,
  shellHeights,
  shellShadow,
  uiOverlays,
} from "../../uiTokens";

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

const buildHeaderStyles = (
  theme: MantineTheme,
  isDark: boolean,
  visualMode: boolean,
) =>
  visualMode
    ? {
        borderBottom: shellBorder(theme, isDark),
        backgroundColor: shellHeaderBackground(isDark),
        backdropFilter: "blur(16px)",
        boxShadow: shellShadow(isDark),
        position: "static" as const,
      }
    : {
        borderBottom: shellBorder(theme, isDark),
        backgroundColor: shellHeaderBackground(isDark),
        backdropFilter: "blur(16px)",
        boxShadow: shellShadow(isDark),
      };

const buildMainStyles = (
  theme: MantineTheme,
  isDark: boolean,
  visualMode: boolean,
) =>
  visualMode
    ? {
        backgroundColor: appBackground(theme, isDark),
        paddingTop: 0,
        paddingBottom: 0,
        paddingInlineStart: 0,
        paddingInlineEnd: 0,
        minHeight: "auto",
        height: "auto",
        overflow: "visible",
      }
    : {
        backgroundColor: appBackground(theme, isDark),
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

export function PublicMeetingView({
  meeting,
  share,
  isLoading,
  hasError,
  needsAuthHint,
}: PublicMeetingViewProps) {
  const theme = useMantineTheme();
  const colorScheme = useComputedColorScheme("dark");
  const isDark = colorScheme === "dark";
  const visualMode = useVisualMode();

  useSharePageMeta();

  const headerStyles = buildHeaderStyles(theme, isDark, visualMode);
  const mainStyles = buildMainStyles(theme, isDark, visualMode);

  return (
    <AppShell
      padding={0}
      header={{ height: shellHeights.header }}
      style={{
        minHeight: visualMode ? "100vh" : undefined,
        height: visualMode ? "auto" : undefined,
        overflow: visualMode ? "visible" : undefined,
      }}
      styles={{
        header: headerStyles,
        main: mainStyles,
      }}
    >
      <AppShell.Header p="md">
        <SiteHeader
          showNavbarToggle={false}
          navbarOpened={false}
          onNavbarToggle={() => {}}
          context="marketing"
        />
      </AppShell.Header>
      <AppShell.Main>
        <Box
          py={{ base: "xl", md: "xl" }}
          style={{ backgroundImage: portalBackground(isDark) }}
        >
          <Container size="md" px={pagePaddingX}>
            <Surface
              p="lg"
              style={{ position: "relative", overflow: "hidden" }}
            >
              <LoadingOverlay
                visible={isLoading}
                overlayProps={uiOverlays.loading}
                loaderProps={{ size: "md" }}
              />
              <PublicMeetingBody
                meeting={meeting}
                share={share}
                isLoading={isLoading}
                hasError={hasError}
                needsAuthHint={needsAuthHint}
              />
            </Surface>
          </Container>
          <SiteFooter />
        </Box>
      </AppShell.Main>
    </AppShell>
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
