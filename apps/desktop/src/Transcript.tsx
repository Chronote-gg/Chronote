import {
  memo,
  Fragment,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent,
} from "react";
import {
  IconArrowDown,
  IconArrowUp,
  IconFilter,
  IconPlayerPlayFilled,
  IconSearch,
  IconX,
} from "@tabler/icons-react";
import { FindBar, findPattern, useFindField } from "./FindBar";
import { transcriptText } from "./meetingText";
import { PlayFromButton } from "./Playback";
import { useTurnPlayback } from "./useTurnPlayback";
import {
  ChapterPicker,
  useTranscriptChapters,
  type Chapters,
} from "./TranscriptChapters";
import { CopyButton } from "./StudioParts";
import {
  eventLabel,
  speakerName,
  useTurnFilters,
  FilterDialog,
  type TurnFilters,
} from "./TranscriptFilters";
import type {
  DesktopTurn,
  DesktopTimeline,
} from "../../../src/types/desktopMeetings";

export function mergeTurns(previous: DesktopTurn[], incoming: DesktopTurn[]) {
  const byId = new Map(previous.map((turn) => [turn.id, turn]));
  for (const turn of incoming) {
    const old = byId.get(turn.id);
    if (turn.draft && old && !old.draft) continue;
    byId.set(turn.id, turn);
  }
  return [...byId.values()].sort(
    (a, b) => (a.offsetSeconds ?? 0) - (b.offsetSeconds ?? 0),
  );
}

export function initials(name: string) {
  const pieces = name.trim().split(/\s+/);
  if (name === "Me") return name;
  return (
    [pieces[0], pieces.length > 1 ? pieces.at(-1) : ""]
      .map((part) => Array.from(part ?? "")[0])
      .join("")
      .toUpperCase() || "?"
  );
}

function MatchedText({ text, query }: { text: string; query: string }) {
  if (!query) return text;
  const parts = text.split(findPattern(query));
  return (
    <>
      {parts.map((part, index) =>
        index % 2 ? <mark key={index}>{part}</mark> : part,
      )}
    </>
  );
}

type RowProps = {
  turn: DesktopTurn;
  query: string;
  tone: number;
  current: boolean;
  meetingUrl?: string;
  tabStop: boolean;
  playTabStop: boolean;
  playing: boolean;
  pause?: () => void;
  playFrom?: (seconds: number) => void;
};
const Row = memo(function Row({
  turn,
  query,
  tone,
  current,
  meetingUrl,
  tabStop,
  playTabStop,
  playing,
  pause,
  playFrom,
}: RowProps) {
  const speaker = speakerName(turn);
  const seconds = turn.offsetSeconds;
  return (
    <div
      className="speech"
      tabIndex={-1}
      data-tone={tone}
      data-turn={turn.id}
      data-playing={playing || undefined}
      aria-current={current ? true : undefined}
    >
      <span className="speaker-initials" aria-hidden="true">
        {initials(speaker)}
      </span>
      <div className="speech-copy">
        <div className="speech-byline">
          <strong>
            <MatchedText text={speaker} query={query} />
          </strong>
          {meetingUrl && turn.time ? (
            <CopyButton
              time={turn.time}
              label={`Copy link to ${speaker} at ${turn.time}`}
              value={
                meetingUrl + "?" + new URLSearchParams({ eventId: turn.id })
              }
              tabIndex={tabStop ? 0 : -1}
            />
          ) : (
            <span>{turn.time}</span>
          )}
          {turn.type === "voice" && seconds !== undefined ? (
            <PlayFromButton
              className="play-here"
              tabIndex={playTabStop ? 0 : -1}
              label={speaker + " at " + turn.time}
              at={seconds}
              playFrom={playFrom}
              pause={pause}
            />
          ) : null}
          {turn.type !== "voice" ? (
            <small>{eventLabel(turn.type)}</small>
          ) : null}
        </div>
        <p className={turn.draft ? "interim" : undefined}>
          <MatchedText text={turn.text} query={query} />
        </p>
      </div>
    </div>
  );
});

function useFind(turns: DesktopTurn[]) {
  const field = useFindField("transcript");
  const { query } = field;
  const matches = useMemo(() => {
    const q = query.toLocaleLowerCase();
    return q
      ? turns.filter((t) =>
          [speakerName(t), t.text].some((value) =>
            value.toLocaleLowerCase().includes(q),
          ),
        )
      : [];
  }, [turns, query]);
  const { match, bar } = field.results(matches);
  return { ...field, bar, match: match?.id };
}

function TranscriptTools({
  turns,
  chapters,
  jump,
  filtered,
}: {
  turns: DesktopTurn[];
  filtered: boolean;
  chapters: Chapters;
  jump: (index: number, seconds: number) => void;
}) {
  const text = useMemo(() => transcriptText(turns), [turns]);
  return (
    <div className="row transcript-tools">
      <ChapterPicker chapters={chapters} jump={jump} />
      <CopyButton
        label={filtered ? "Copy matches" : "Copy transcript"}
        value={text}
      />
    </div>
  );
}

function TurnActions({
  filters,
  find,
  live,
  chapters,
  jump,
}: {
  filters: TurnFilters;
  find: ReturnType<typeof useFind>;
  live: boolean;
  chapters: Chapters;
  jump: (index: number, seconds: number) => void;
}) {
  if (find.open) return <FindBar {...find.bar} />;
  if (!filters.turns.length && !filters.active) return null;
  return (
    <>
      {!live && filters.visible.length ? (
        <TranscriptTools
          turns={filters.visible}
          chapters={chapters}
          jump={jump}
          filtered={filters.active}
        />
      ) : null}
      <div className="turn-actions" data-live={live}>
        <button
          className="icon"
          onClick={find.show}
          title="Find in transcript (Ctrl+F)"
          aria-label="Search transcript"
        >
          <IconSearch />
        </button>
        <button
          className="icon"
          onClick={() => filters.setEditing(true)}
          title="Filter by speaker or event"
          aria-label="Filter transcript"
          aria-pressed={filters.active}
        >
          <IconFilter />
        </button>
      </div>
      {filters.active ? (
        <div className="active-filter row">
          <small>
            {filters.visible.length} of {filters.turns.length} lines
          </small>
          {filters.filter.speaker ? (
            <small className="tag">{filters.filter.speaker}</small>
          ) : null}
          {filters.filter.types.map((type) => (
            <small className="tag" key={type}>
              {eventLabel(type)}
            </small>
          ))}
          <button className="quiet" onClick={filters.reset}>
            Clear filters
            <IconX />
          </button>
        </div>
      ) : null}
      {filters.editing ? <FilterDialog state={filters} /> : null}
    </>
  );
}

function stepThroughLines(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  const button = event.target;
  if (
    !(button instanceof HTMLButtonElement) ||
    !button.matches(".moment-link, .play-here")
  )
    return;
  event.preventDefault();
  const links = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(
      button.matches(".play-here") ? ".play-here" : ".moment-link",
    ),
  );
  const next =
    links[links.indexOf(button) + (event.key === "ArrowUp" ? -1 : 1)];
  next?.focus();
}

function rowFocus(turns: DesktopTurn[], match?: string) {
  const tabStop =
    turns.find((turn) => turn.id === match && turn.time) ??
    turns.find((turn) => turn.time);
  const playTabStop =
    tabStop?.type === "voice" && tabStop.offsetSeconds !== undefined
      ? tabStop
      : turns.find(
          (turn) => turn.type === "voice" && turn.offsetSeconds !== undefined,
        );
  return { tabStop, playTabStop };
}

function JumpButton({
  live,
  following,
  playback,
  jump,
}: {
  live: boolean;
  following: boolean;
  playback: ReturnType<typeof useTurnPlayback>;
  jump: () => void;
}) {
  const resume = playback.returnToLine;
  if (!resume && (playback.watching || live === following)) return null;
  const label = resume
    ? "Back to audio"
    : live
      ? "Jump to live"
      : "Back to top";
  const Icon = resume
    ? IconPlayerPlayFilled
    : live
      ? IconArrowDown
      : IconArrowUp;
  return (
    <button
      className="jump"
      title={label}
      aria-label={label}
      onClick={resume ?? jump}
    >
      <Icon />
      <span>{label}</span>
    </button>
  );
}

function focusRow(pane: HTMLDivElement | null, index: number) {
  const row = pane?.querySelectorAll<HTMLElement>("[data-turn]").item(index);
  if (row) {
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "center" });
  }
}

export function Transcript({
  turns: allTurns,
  live = false,
  empty,
  notice,
  chapters: entries,
  recordingStart = 0,
  initialSpeaker,
  initialEvent,
  meetingUrl,
}: {
  initialSpeaker?: string;
  initialEvent?: string;
  meetingUrl?: string;
  turns: DesktopTurn[];
  live?: boolean;
  empty?: ReactNode;
  notice?: ReactNode;
  chapters?: DesktopTimeline["chapters"];
  recordingStart?: number;
}) {
  const feed = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(live);
  const filters = useTurnFilters(allTurns, initialSpeaker);
  const turns = filters.visible;
  const find = useFind(turns);
  const playback = useTurnPlayback(feed, allTurns, turns, find.open);
  const chapters = useTranscriptChapters(
    entries,
    turns,
    recordingStart,
    playback,
  );
  const { tabStop, playTabStop } = rowFocus(turns, find.match ?? initialEvent);
  const linkedIndex = useMemo(
    () =>
      initialEvent
        ? allTurns.findIndex((turn) => turn.id === initialEvent)
        : -1,
    [allTurns, initialEvent],
  );
  useLayoutEffect(() => {
    if (linkedIndex >= 0 && !document.querySelector("dialog[open]"))
      focusRow(feed.current, linkedIndex);
  }, [linkedIndex]);
  const colors = useMemo(() => {
    const tones = new Map<string, number>([["Me", 0]]);
    for (const turn of allTurns) {
      const name = turn.speaker ?? "";
      if (!tones.has(name)) tones.set(name, 1 + ((tones.size - 1) % 5));
    }
    return tones;
  }, [allTurns]);
  useLayoutEffect(() => {
    const pane = feed.current;
    if (pane && following && live && !find.open)
      pane.scrollTop = pane.scrollHeight;
  }, [turns, following, live, find.open]);
  useLayoutEffect(() => {
    const pane = feed.current;
    if (!pane || !following || !live || find.open) return;
    const observer = new ResizeObserver(() => {
      pane.scrollTop = pane.scrollHeight;
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, [following, live, find.open]);
  useLayoutEffect(() => {
    if (!find.match) return;
    feed.current
      ?.querySelector('[aria-current="true"]')
      ?.scrollIntoView({ block: "center" });
  }, [find.match]);
  function jump() {
    find.close();
    const pane = feed.current;
    if (pane) pane.scrollTop = live ? pane.scrollHeight : 0;
    setFollowing(live);
  }
  function seek(index: number, seconds: number) {
    if (index >= 0) return focusRow(feed.current, index);
    feed.current
      ?.querySelector<HTMLElement>('[data-chapter="' + seconds + '"]')
      ?.focus();
  }
  return (
    <section
      className="transcript"
      aria-label={live ? "Live transcript" : "Transcript"}
    >
      {notice}
      {initialEvent && linkedIndex < 0 ? (
        <div role="status" className="notice">
          The linked line isn’t in this transcript. You can still search the
          available text.
        </div>
      ) : null}
      <div className="transcript-body">
        <TurnActions
          live={live}
          find={find}
          filters={filters}
          chapters={chapters}
          jump={seek}
        />
        <div
          ref={feed}
          className="turns"
          role="region"
          aria-label="Transcript text"
          tabIndex={0}
          onKeyDown={stepThroughLines}
          onScroll={(event) => {
            const pane = event.currentTarget;
            if (live)
              setFollowing(
                pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 28,
              );
            else {
              playback.onScroll(pane);
              setFollowing(pane.scrollTop > pane.clientHeight);
            }
          }}
        >
          {turns.length ? (
            <>
              {turns.map((turn) => (
                <Fragment key={turn.id}>
                  {chapters.headings(turn)}
                  <Row
                    turn={turn}
                    query={find.query}
                    current={turn.id === find.match}
                    meetingUrl={live ? undefined : meetingUrl}
                    playing={playback.playing.includes(turn.id)}
                    pause={
                      playback.playing.includes(turn.id)
                        ? playback.pause
                        : undefined
                    }
                    playFrom={playback.playFrom}
                    tabStop={turn === tabStop}
                    playTabStop={turn === playTabStop}
                    tone={colors.get(turn.speaker ?? "") ?? 1}
                  />
                </Fragment>
              ))}
              {chapters.headings()}
            </>
          ) : filters.active ? (
            <div className="blank">No lines match these filters.</div>
          ) : (
            empty
          )}
        </div>
        {turns.length && !find.open ? (
          <JumpButton
            live={live}
            following={following}
            playback={playback}
            jump={jump}
          />
        ) : null}
      </div>
    </section>
  );
}
