import { ActionIcon, Tooltip } from "@mantine/core";
import { IconPlayerPause, IconPlayerPlay } from "@tabler/icons-react";
import { uiControls } from "../uiTokens";
import type { MeetingChapter } from "../../types/meetingChapters";

export type ChapterPlayback = {
  playingChapter?: number;
  play: (seconds: number) => void;
  pause: () => void;
  anchorId: (seconds: number) => string;
  jump: (seconds: number) => boolean;
};

export function ChapterPlaybackButton({
  chapter,
  playback,
}: {
  chapter: MeetingChapter;
  playback: ChapterPlayback;
}) {
  const playing = playback.playingChapter === chapter.seconds;
  const label = playing ? "Pause chapter" : "Play chapter";
  const Icon = playing ? IconPlayerPause : IconPlayerPlay;
  return (
    <Tooltip label={label} events={{ hover: true, focus: true, touch: false }}>
      <ActionIcon
        aria-label={`${label}, ${chapter.title}`}
        variant="subtle"
        color="cyan"
        size="lg"
        onClick={
          playing ? playback.pause : () => playback.play(chapter.seconds)
        }
      >
        <Icon style={uiControls.icon} aria-hidden="true" />
      </ActionIcon>
    </Tooltip>
  );
}
