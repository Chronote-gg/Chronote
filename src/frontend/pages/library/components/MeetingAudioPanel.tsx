import {
  meetingAudioKey,
  meetingAudioSource,
} from "../../../services/meetingAudioSource";
import { useRef, useState, type RefObject } from "react";
import { Button, Group, Stack, Text } from "@mantine/core";
import type { MeetingChapter } from "../../../../types/meetingChapters";
import { formatElapsedSeconds } from "../../../../utils/time";
import Surface from "../../../components/Surface";
import {
  ChapterPlaybackButton,
  type ChapterPlayback,
} from "../../../components/ChapterPlaybackButton";

type MeetingAudioPanelProps = {
  audioUrl?: string | null;
  accessEnabled?: boolean;
  audioRef?: RefObject<HTMLAudioElement | null>;
  chapters?: MeetingChapter[];
  chapterPlayback?: ChapterPlayback;
  chapterHeadingsVisible?: boolean;
  onDurationChange?: (seconds: number) => void;
  onPlaybackTimeChange?: (seconds: number | null) => void;
};

export function MeetingAudioPanel({
  audioUrl,
  accessEnabled = true,
  ...controls
}: MeetingAudioPanelProps) {
  return (
    <Surface p="sm" tone="soft" data-testid="meeting-audio">
      <Text fw={600} size="sm" mb={4}>
        Audio
      </Text>
      {!accessEnabled ? (
        <Text size="sm" c="dimmed">
          Audio recording access is disabled for this server.
        </Text>
      ) : audioUrl ? (
        <RecordingControls
          key={meetingAudioKey(audioUrl)}
          audioUrl={audioUrl}
          {...controls}
        />
      ) : (
        <Text size="sm" c="dimmed">
          Audio isn't available for this meeting yet.
        </Text>
      )}
    </Surface>
  );
}

function RecordingControls({
  audioUrl,
  audioRef,
  onDurationChange,
  onPlaybackTimeChange,
  chapters: candidates = [],
  chapterPlayback,
  chapterHeadingsVisible = false,
}: MeetingAudioPanelProps & { audioUrl: string }) {
  const localAudioRef = useRef<HTMLAudioElement>(null);
  const playerRef = audioRef ?? localAudioRef;
  // Replacing src resets the playhead, even when the recording is paused.
  const [activeUrl, setActiveUrl] = useState<string>();
  const resumeAt = useRef(0);
  const source = activeUrl ?? audioUrl;
  const releaseSource = () => {
    setActiveUrl(undefined);
    onPlaybackTimeChange?.(null);
  };
  const [position, setPosition] = useState(0);
  const [localDuration, setLocalDuration] = useState(0);
  const reportDuration = onDurationChange ?? setLocalDuration;
  const chapters = localDuration
    ? candidates.filter(({ seconds }) => seconds < localDuration)
    : candidates;
  const jump = chapterHeadingsVisible ? chapterPlayback?.jump : undefined;
  const activeChapter = chapters.findLastIndex(
    ({ seconds }) => seconds <= position,
  );
  return (
    <>
      <audio
        aria-label="Meeting recording"
        ref={playerRef}
        onDurationChange={(event) => {
          const length = event.currentTarget.duration;
          reportDuration(Number.isFinite(length) ? length : 0);
        }}
        controls
        preload="metadata"
        onLoadedMetadata={(event) => {
          if (!resumeAt.current) return;
          event.currentTarget.currentTime = resumeAt.current;
          resumeAt.current = 0;
        }}
        onPlay={() => setActiveUrl(source)}
        onPlaying={(event) =>
          onPlaybackTimeChange?.(event.currentTarget.currentTime)
        }
        onTimeUpdate={(event) => {
          const audio = event.currentTarget;
          if (chapters.length) setPosition(audio.currentTime);
          onPlaybackTimeChange?.(
            audio.paused || audio.ended || audio.seeking
              ? null
              : audio.currentTime,
          );
        }}
        onPause={() => onPlaybackTimeChange?.(null)}
        onSeeking={() => {
          setActiveUrl(source);
          onPlaybackTimeChange?.(null);
        }}
        onWaiting={() => onPlaybackTimeChange?.(null)}
        onEnded={releaseSource}
        onEmptied={() => {
          reportDuration(0);
          setPosition(0);
          onPlaybackTimeChange?.(null);
        }}
        onError={(event) => {
          if (activeUrl) resumeAt.current = event.currentTarget.currentTime;
          releaseSource();
        }}
        style={{ width: "100%", height: 38, display: "block" }}
        {...meetingAudioSource(source)}
      />
      {chapters.length > 0 ? (
        <details>
          <Text
            component="summary"
            size="sm"
            fw={600}
            pt="xs"
            style={{ cursor: "pointer" }}
          >
            Chapters ({chapters.length})
          </Text>
          <Stack
            component="ul"
            aria-label="Chapters"
            gap={0}
            m={0}
            p={0}
            style={{ listStyle: "none" }}
          >
            {chapters.map((chapter, index) => (
              <Group component="li" key={chapter.seconds} gap={4} wrap="nowrap">
                <Button
                  fullWidth
                  style={{ flex: 1, minWidth: 0 }}
                  justify="space-between"
                  variant={index === activeChapter ? "light" : "subtle"}
                  color="cyan"
                  aria-current={index === activeChapter ? "true" : undefined}
                  title={
                    jump
                      ? "Jump to chapter in transcript"
                      : "Seek to chapter in audio"
                  }
                  rightSection={formatElapsedSeconds(chapter.seconds)}
                  styles={{
                    root: { minHeight: 32, height: "auto", padding: "4px 8px" },
                    inner: { height: "auto" },
                    label: {
                      display: "block",
                      height: "auto",
                      whiteSpace: "normal",
                      textAlign: "left",
                      overflowWrap: "anywhere",
                      lineHeight: "var(--mantine-line-height-sm)",
                      textBoxTrim: "none",
                    },
                  }}
                  onClick={() => {
                    if (jump?.(chapter.seconds)) return;
                    const audio = playerRef.current;
                    if (
                      audio &&
                      (!Number.isFinite(audio.duration) ||
                        chapter.seconds < audio.duration)
                    ) {
                      audio.currentTime = chapter.seconds;
                      setPosition(chapter.seconds);
                    }
                  }}
                >
                  {chapter.title}
                </Button>
                {chapterPlayback ? (
                  <ChapterPlaybackButton
                    chapter={chapter}
                    playback={chapterPlayback}
                  />
                ) : null}
              </Group>
            ))}
          </Stack>
        </details>
      ) : null}
    </>
  );
}

export default MeetingAudioPanel;
