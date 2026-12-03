import { useEffect, useRef, useState } from "react";
import { notifications } from "@mantine/notifications";
import type { MeetingEvent } from "../../../../types/meetingTimeline";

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
    const position = seconds === null ? -1 : seconds + recordingStart;
    const active = displayEvents
      .filter(
        (event) =>
          event.type === "voice" &&
          event.speechRanges?.some(
            ({ start, end }) => start <= position && position < end,
          ),
      )
      .map(({ id }) => id);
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
      onPlaybackTimeChange: fullScreen ? updatePlaybackEvent : undefined,
    },
    timelineProps: {
      playbackEventIds,
      onPlayFrom:
        meeting?.audioAccessEnabled && audioUrl ? playRecordingFrom : undefined,
    },
  };
}
