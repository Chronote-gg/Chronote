import { useMemo, useState } from "react";
import type { DesktopTurn } from "../../../src/types/desktopMeetings";
import { Dialog } from "./StudioParts";

const labels = new Map([
  ["voice", "Voice"],
  ["chat", "Chat"],
  ["tts", "Spoken chat"],
  ["presence", "Joins and leaves"],
  ["bot", "Chronote events"],
]);
export const eventLabel = (type: string) => labels.get(type) ?? "Event";
export const speakerName = (turn: DesktopTurn) =>
  turn.speaker || (turn.type === "bot" ? "Chronote" : "Speaker");

type Filter = { speaker: string; types: string[] };
const all: Filter = { speaker: "", types: [] };

function filterEvents(turns: DesktopTurn[], filter: Filter) {
  if (!filter.speaker && !filter.types.length) return turns;
  return turns.filter(
    (turn) =>
      (!filter.speaker || speakerName(turn) === filter.speaker) &&
      (!filter.types.length || filter.types.includes(turn.type)),
  );
}

export function useTurnFilters(turns: DesktopTurn[], speaker = "") {
  const [filter, apply] = useState<Filter>({ ...all, speaker });
  const [editing, setEditing] = useState(false);
  const visible = useMemo(() => filterEvents(turns, filter), [turns, filter]);
  return {
    turns,
    filter,
    visible,
    apply,
    editing,
    setEditing,
    active: Boolean(filter.speaker || filter.types.length),
    reset: () => apply(all),
  };
}
export type TurnFilters = ReturnType<typeof useTurnFilters>;

export function FilterDialog({ state }: { state: TurnFilters }) {
  const [draft, setDraft] = useState(state.filter);
  const { turns } = state;
  const choices = useMemo(
    () =>
      [...new Set(turns.map(speakerName))].sort((a, b) => a.localeCompare(b)),
    [turns],
  );
  const types = useMemo(() => [...new Set(turns.map((t) => t.type))], [turns]);
  const count = filterEvents(turns, draft).length;
  function toggle(type: string) {
    setDraft((old) => ({
      ...old,
      types: old.types.includes(type)
        ? old.types.filter((t) => t !== type)
        : [...old.types, type],
    }));
  }
  const close = () => state.setEditing(false);
  return (
    <Dialog title="Filter transcript" close={close}>
      <label>
        Speaker
        <select
          value={draft.speaker}
          onChange={(e) =>
            setDraft({ ...draft, speaker: e.currentTarget.value })
          }
        >
          <option value="">All speakers</option>
          {choices.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      {types.length > 1 ? (
        <fieldset className="event-picker">
          <legend>Include</legend>
          <button
            aria-pressed={!draft.types.length}
            onClick={() => setDraft({ ...draft, types: [] })}
          >
            All events
          </button>
          {types.map((type) => (
            <button
              key={type}
              aria-pressed={draft.types.includes(type)}
              onClick={() => toggle(type)}
            >
              {eventLabel(type)}
            </button>
          ))}
        </fieldset>
      ) : null}
      <div className="row wrap setting-actions">
        <button
          className="quiet"
          onClick={() => {
            state.reset();
            close();
          }}
        >
          Clear filters
        </button>
        <button
          className="primary push"
          onClick={() => {
            state.apply(draft);
            close();
          }}
        >
          Show {count} {count === 1 ? "line" : "lines"}
        </button>
      </div>
    </Dialog>
  );
}
