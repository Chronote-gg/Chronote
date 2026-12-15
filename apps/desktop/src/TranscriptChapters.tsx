import { useMemo } from "react";
import type { MeetingChapter } from "../../../src/types/meetingChapters";
import type { DesktopTurn } from "../../../src/types/desktopMeetings";
import { groupTranscriptChapters } from "../../../src/frontend/utils/groupTranscriptChapters";
import { clock, PlayFromButton } from "./Playback";
import type { useTurnPlayback } from "./useTurnPlayback";

type Player = ReturnType<typeof useTurnPlayback>;
const empty: MeetingChapter[] = [];

export function useTranscriptChapters(
  chapters: MeetingChapter[] = empty,
  turns: DesktopTurn[],
  start: number,
  player: Player,
) {
  const { end, position } = player;
  const available = useMemo(() => {
    if (!chapters.length || !turns.some((turn) => turn.type === "voice"))
      return empty;
    return end === undefined
      ? chapters
      : chapters.filter((chapter) => chapter.seconds + start < end);
  }, [chapters, turns, end, start]);
  const groups = useMemo(
    () => groupTranscriptChapters(available, turns, start),
    [available, turns, start],
  );
  const current =
    position === undefined
      ? undefined
      : available
          .filter((chapter) => chapter.seconds + start <= position)
          .at(-1);
  function indexOf(seconds: number) {
    return turns.findIndex((turn) =>
      groups.get(turn)?.some((chapter) => chapter.seconds === seconds),
    );
  }
  function headings(turn?: DesktopTurn) {
    return groups
      .get(turn)
      ?.map((chapter) => (
        <ChapterHeader
          key={chapter.seconds}
          chapter={chapter}
          start={start}
          current={current === chapter}
          player={player}
        />
      ));
  }
  return { available, current, indexOf, headings };
}

export type Chapters = ReturnType<typeof useTranscriptChapters>;

export function ChapterPicker({
  chapters,
  jump,
}: {
  chapters: Chapters;
  jump: (index: number, seconds: number) => void;
}) {
  if (!chapters.available.length) return null;
  function choose(value: string) {
    if (!value) return;
    const seconds = Number(value);
    jump(chapters.indexOf(seconds), seconds);
  }
  return (
    <select
      aria-label="Jump to chapter"
      value=""
      onChange={(event) => choose(event.currentTarget.value)}
    >
      <option value="">{chapters.current?.title ?? "Jump to chapter"}</option>
      {chapters.available.map((chapter) => (
        <option key={chapter.seconds} value={chapter.seconds}>
          {clock(chapter.seconds)} · {chapter.title}
        </option>
      ))}
    </select>
  );
}

function ChapterHeader({
  chapter,
  start,
  current,
  player,
}: {
  chapter: MeetingChapter;
  start: number;
  current: boolean;
  player: Player;
}) {
  return (
    <div
      className="chapter-heading"
      data-chapter={chapter.seconds}
      data-current={current || undefined}
      tabIndex={-1}
    >
      <span>Audio {clock(chapter.seconds)}</span>
      <h2>{chapter.title}</h2>
      <PlayFromButton
        at={chapter.seconds + start}
        label={"chapter, " + chapter.title}
        playFrom={player.playFrom}
        pause={current ? player.pause : undefined}
      />
    </div>
  );
}
