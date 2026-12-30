import { useEffect, useId, useMemo, useRef, useState } from "react";
import { notifications } from "@mantine/notifications";
import type { MeetingChapter } from "../../../../types/meetingChapters";
import type {
  MeetingEvent,
  MeetingEventType,
} from "../../../../types/meetingTimeline";
import type { ChapterPlayback } from "../../../components/ChapterPlaybackButton";
import { meetingAudioKey } from "../../../services/meetingAudioSource";

function activePlaybackRows(voice: MeetingEvent[], position: number): string[] {
  const verified = voice
    .filter((event) =>
      event.speechRanges?.some(
        ({ start, end }) => start <= position && position < end,
      ),
    )
    .map(({ id }) => id);
  if (verified.length) return verified;
  let latest: MeetingEvent | undefined;
  let latestOffset = 0;
  for (const event of voice) {
    const offset = event.offsetSeconds;
    if (offset !== undefined && offset >= latestOffset && offset <= position) {
      latest = event;
      latestOffset = offset;
    }
  }
  return latest && !latest.speechRanges?.length ? [latest.id] : [];
}

type PlaybackView = {
  compact: boolean;
  mobile: boolean;
  liveStreamEnabled: boolean;
  activeFilters: MeetingEventType[];
};

function voiceRowsVisible(
  { compact, liveStreamEnabled, activeFilters }: PlaybackView,
  transcriptAccessEnabled?: boolean,
) {
  const hasTranscript = compact ? liveStreamEnabled : transcriptAccessEnabled;
  if (!hasTranscript) return false;
  return activeFilters.length === 0 || activeFilters.includes("voice");
}

export function useMeetingPlayback(
  displayEvents: MeetingEvent[],
  view: PlaybackView,
  selectedMeetingId: string | null | undefined,
  meeting:
    | {
        audioUrl?: string | null;
        audioAccessEnabled?: boolean;
        transcriptAccessEnabled?: boolean;
        audioStartOffsetSeconds?: number;
        chapters?: MeetingChapter[];
      }
    | null
    | undefined,
) {
  const audioUrl = meeting?.audioAccessEnabled ? meeting.audioUrl : undefined;
  const recordingKey = audioUrl && meetingAudioKey(audioUrl);
  const recordingStart = meeting?.audioStartOffsetSeconds ?? 0;
  const [duration, setDuration] = useState(0);
  const availableChapters = audioUrl ? meeting?.chapters : undefined;
  const chapters = useMemo(
    () =>
      availableChapters?.filter(
        ({ seconds }) => !duration || seconds < duration,
      ),
    [availableChapters, duration],
  );
  const showVoice = voiceRowsVisible(view, meeting?.transcriptAccessEnabled);
  const headings = showVoice ? chapters : undefined;
  const voiceRows = useMemo(
    () =>
      showVoice ? displayEvents.filter((event) => event.type === "voice") : [],
    [displayEvents, showVoice],
  );
  const chapterAnchorPrefix = useId();
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playbackEventIds, setPlaybackEventIds] = useState<string[]>([]);
  const [playingChapter, setPlayingChapter] = useState<number>();
  useEffect(() => {
    setPlaybackEventIds([]);
    setPlayingChapter(undefined);
    setDuration(0);
  }, [view.compact, view.mobile, selectedMeetingId, recordingKey]);

  const updatePlaybackEvent = (seconds: number | null) => {
    setPlayingChapter(
      seconds === null
        ? undefined
        : chapters?.findLast((chapter) => chapter.seconds <= seconds)?.seconds,
    );
    const active =
      seconds === null
        ? []
        : activePlaybackRows(voiceRows, seconds + recordingStart);
    setPlaybackEventIds((previous) =>
      previous.length === active.length &&
      previous.every((id, index) => id === active[index])
        ? previous
        : active,
    );
  };

  const playAt = async (seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;

    try {
      audio.currentTime = seconds;
      await audio.play();
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      notifications.show({ message: "Couldn't play the meeting recording." });
    }
  };

  const pause = () => audioRef.current?.pause();
  const anchorId = (seconds: number) =>
    `${chapterAnchorPrefix}-chapter-${seconds}`;
  const chapterPlayback: ChapterPlayback = {
    playingChapter,
    play: playAt,
    pause,
    anchorId,
    jump: (seconds) => {
      const anchor = document.getElementById(anchorId(seconds));
      if (!anchor) return false;
      anchor.focus({ preventScroll: true });
      anchor.scrollIntoView({ block: "start" });
      return true;
    },
  };

  return {
    audioPanelProps: {
      audioRef,
      chapters,
      chapterHeadingsVisible: Boolean(headings?.length),
      onDurationChange: setDuration,
      onPlaybackTimeChange: updatePlaybackEvent,
      chapterPlayback,
    },
    timelineProps: {
      playbackEventIds,
      onPause: pause,
      chapters: headings,
      chapterPlayback: headings?.length ? chapterPlayback : undefined,
      recordingStart,
      onPlayFrom: audioUrl
        ? (seconds: number) => playAt(Math.max(0, seconds - recordingStart))
        : undefined,
    },
  };
}
