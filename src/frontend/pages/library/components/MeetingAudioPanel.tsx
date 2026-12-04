import { useRef, useState, type RefObject } from "react";
import {
  Button,
  Divider,
  Group,
  Stack,
  Switch,
  Text,
  ThemeIcon,
} from "@mantine/core";
import type { MeetingChapter } from "../../../../types/meetingChapters";
import { formatElapsedSeconds } from "../../../../utils/time";
import { IconMicrophone } from "@tabler/icons-react";
import Surface from "../../../components/Surface";

type MeetingAudioPanelProps = {
  audioUrl?: string | null;
  accessEnabled?: boolean;
  audioRef?: RefObject<HTMLAudioElement | null>;
  chapters?: MeetingChapter[];
  chaptersVisible?: boolean;
  chaptersPending?: boolean;
  onChaptersVisibilityChange?: (visible: boolean) => void;
  onPlaybackTimeChange?: (seconds: number | null) => void;
};

export function MeetingAudioPanel({
  audioUrl,
  accessEnabled = true,
  audioRef,
  onPlaybackTimeChange,
  chapters = [],
  chaptersVisible = true,
  chaptersPending,
  onChaptersVisibilityChange,
}: MeetingAudioPanelProps) {
  const localAudioRef = useRef<HTMLAudioElement>(null);
  const playerRef = audioRef ?? localAudioRef;
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const playableChapters = chapters.filter(
    ({ seconds }) => !duration || seconds < duration,
  );
  const activeChapter = playableChapters.findLastIndex(
    ({ seconds }) => seconds <= position,
  );
  return (
    <Surface p="md" tone="soft">
      <Group gap="sm" align="center" wrap="wrap">
        <ThemeIcon variant="light" color="cyan">
          <IconMicrophone size={16} />
        </ThemeIcon>
        <Stack gap={0}>
          <Text fw={600}>Audio</Text>
          <Text size="sm" c="dimmed">
            Playback for the full recording.
          </Text>
        </Stack>
      </Group>
      <Divider my="sm" />
      {!accessEnabled ? (
        <Text size="sm" c="dimmed">
          Audio recording access is disabled for this server.
        </Text>
      ) : audioUrl ? (
        <audio
          ref={playerRef}
          onDurationChange={(event) => {
            const length = event.currentTarget.duration;
            setDuration(Number.isFinite(length) ? length : 0);
          }}
          controls
          preload="metadata"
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
          onSeeking={() => onPlaybackTimeChange?.(null)}
          onWaiting={() => onPlaybackTimeChange?.(null)}
          onEnded={() => onPlaybackTimeChange?.(null)}
          onEmptied={() => {
            setDuration(0);
            setPosition(0);
            onPlaybackTimeChange?.(null);
          }}
          onError={() => onPlaybackTimeChange?.(null)}
          style={{ width: "100%" }}
          src={audioUrl}
        />
      ) : (
        <Text size="sm" c="dimmed">
          Audio isn't available for this meeting yet.
        </Text>
      )}
      {accessEnabled &&
      audioUrl &&
      (onChaptersVisibilityChange || playableChapters.length > 0) ? (
        <Stack gap="xs" mt="md">
          <Group justify="space-between">
            <Text component="h3" size="sm" fw={600}>
              Chapters
            </Text>
            {onChaptersVisibilityChange ? (
              <Switch
                label="Show chapters"
                checked={chaptersVisible}
                disabled={chaptersPending}
                onChange={(event) =>
                  onChaptersVisibilityChange(event.currentTarget.checked)
                }
              />
            ) : null}
          </Group>
          {chaptersVisible ? (
            <Stack
              component="ul"
              aria-label="Chapters"
              gap={4}
              m={0}
              p={0}
              style={{ listStyle: "none" }}
            >
              {playableChapters.map(({ title, seconds }, index) => (
                <li key={seconds}>
                  <Button
                    fullWidth
                    justify="space-between"
                    variant={index === activeChapter ? "light" : "subtle"}
                    color="cyan"
                    aria-current={index === activeChapter ? "true" : undefined}
                    rightSection={formatElapsedSeconds(seconds)}
                    disabled={!duration}
                    styles={{
                      label: { whiteSpace: "normal", textAlign: "left" },
                      root: { minHeight: 36, height: "auto" },
                    }}
                    onClick={() => {
                      const audio = playerRef.current;
                      if (audio && seconds < audio.duration) {
                        audio.currentTime = seconds;
                        setPosition(seconds);
                      }
                    }}
                  >
                    {title}
                  </Button>
                </li>
              ))}
            </Stack>
          ) : null}
        </Stack>
      ) : null}
    </Surface>
  );
}

export default MeetingAudioPanel;
