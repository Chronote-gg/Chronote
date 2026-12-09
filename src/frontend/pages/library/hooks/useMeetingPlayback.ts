import { useEffect, useRef, useState } from "react";
import { notifications } from "@mantine/notifications";
import type { MeetingEvent } from "../../../../types/meetingTimeline";

function activePlaybackRows(
  events: MeetingEvent[],
  position: number,
): string[] {
  const voice = events.filter((event) => event.type === "voice");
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

export function useMeetingPlayback(
  displayEvents: MeetingEvent[],
  fullScreen: boolean,
  selectedMeetingId: string | null | undefined,
  meeting:
    | {
        audioUrl?: string | null;
        audioAccessEnabled?: boolean;
        audioStartOffsetSeconds?: number;
      }
    | null
    | undefined,
) {
  const audioUrl = meeting?.audioUrl;
  const recordingStart = meeting?.audioStartOffsetSeconds ?? 0;
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playbackEventIds, setPlaybackEventIds] = useState<string[]>([]);
  useEffect(() => {
    setPlaybackEventIds([]);
  }, [fullScreen, selectedMeetingId, audioUrl]);

  const updatePlaybackEvent = (seconds: number | null) => {
    const active =
      seconds === null
        ? []
        : activePlaybackRows(displayEvents, seconds + recordingStart);
    setPlaybackEventIds((previous) =>
      previous.length === active.length &&
      previous.every((id, index) => id === active[index])
        ? previous
        : active,
    );
  };

  const playRecordingFrom = async (seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;

    try {
      audio.currentTime = Math.max(0, seconds - recordingStart);
      await audio.play();
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      notifications.show({ message: "Couldn't play the meeting recording." });
    }
  };

  return {
    audioPanelProps: {
      audioRef,
      onPlaybackTimeChange: updatePlaybackEvent,
    },
    timelineProps: {
      playbackEventIds,
      onPause: () => audioRef.current?.pause(),
      onPlayFrom:
        meeting?.audioAccessEnabled && audioUrl ? playRecordingFrom : undefined,
    },
  };
}
