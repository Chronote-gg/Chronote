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
  const [playbackEventId, setPlaybackEventId] = useState<string | null>(null);
  useEffect(() => {
    setPlaybackEventId(null);
  }, [fullScreen, selectedMeetingId, audioUrl]);

  const updatePlaybackEvent = (seconds: number | null) => {
    let eventId = null;
    let latestOffset = -1;
    if (seconds !== null) {
      for (const event of displayEvents) {
        const offset = event.offsetSeconds;
        if (
          event.type === "voice" &&
          offset !== undefined &&
          offset >= latestOffset &&
          offset >= 0 &&
          offset <= seconds + recordingStart
        ) {
          eventId = event.id;
          latestOffset = offset;
        }
      }
    }
    setPlaybackEventId(eventId);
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
      playbackEventId,
      onPlayFrom:
        meeting?.audioAccessEnabled && audioUrl ? playRecordingFrom : undefined,
    },
  };
}
