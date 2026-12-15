import { useEffect, useState } from "react";
import { IconCheck, IconFileText, IconPlus, IconX } from "@tabler/icons-react";
import {
  displayDate,
  libraryError,
  noFilters,
  readMeetings,
  type LibraryAccount,
  type Meeting,
} from "./library";
import { readWhileMounted } from "./actions";
import type { Attachment, AskState } from "./useAsk";

type Props = {
  account: LibraryAccount;
  serverId: string;
  ask: AskState;
  close: () => void;
};
function unique(rows: Meeting[]) {
  return Array.from(new Map(rows.map((item) => [item.id, item])).values());
}
function useChoices(account: LibraryAccount, serverId: string) {
  const [rows, setRows] = useState<Meeting[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [page, setPage] = useState<{ cursor?: string }>({});
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    setBusy(true);
    setError("");
    return readWhileMounted(
      () =>
        readMeetings(account, "browse", {
          ...noFilters,
          scope: { kind: "guild", serverId },
          cursor: page.cursor,
          timeZoneOffsetMinutes: new Date().getTimezoneOffset(),
        }),
      (result) => {
        const eligible = result.meetings.filter(
          (m) =>
            m.serverId === serverId && !m.personal && m.status === "complete",
        );
        setRows((prev) => unique([...prev, ...eligible]));
        setCursor(result.nextCursor ?? undefined);
      },
      (reason) => setError(libraryError(reason)),
      () => setBusy(false),
    );
  }, [account, serverId, page]);
  return {
    rows,
    busy,
    error,
    more: cursor || error ? () => setPage({ cursor }) : undefined,
  };
}
export function AskMeetings({ serverId, ask, account, close }: Props) {
  const [query, search] = useState("");
  const { rows, busy, error, more } = useChoices(account, serverId);
  const { attached } = ask.draft;
  const results = rows.filter((row) =>
    row.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  function toggle(target: Attachment) {
    const chosen = attached.some((m) => m.id === target.id);
    if (chosen) ask.attach(attached.filter((m) => m.id !== target.id));
    else if (attached.length < 3)
      ask.attach([...attached, { id: target.id, title: target.title }]);
  }
  return (
    <section className="ask-picker" aria-label="Attach meetings">
      <div className="row">
        <h1>Attach meetings</h1>
        <button className="secondary-button push" onClick={close}>
          Done
        </button>
      </div>
      <p className="action-hint">
        <span role="status">{attached.length} of 3 attached.</span> Choose
        completed meetings from this server. Ask can also search other meetings
        you can access here.
      </p>
      <input
        type="search"
        aria-label="Find a loaded meeting"
        placeholder="Filter by meeting name"
        value={query}
        onChange={(event) => search(event.currentTarget.value)}
      />
      <div className="scroll ask-picker-list">
        {results.map((row) => {
          const chosen = attached.some((m) => m.id === row.id);
          return (
            <button
              key={row.id}
              aria-pressed={chosen}
              disabled={!chosen && attached.length >= 3}
              onClick={() => toggle(row)}
            >
              <IconFileText />
              <span>
                {row.title}
                <small>
                  {row.channelName} · {displayDate(row.timestamp)}
                </small>
              </span>
              {chosen ? (
                <IconCheck className="push" />
              ) : (
                <IconPlus className="push" />
              )}
            </button>
          );
        })}
        {!results.length && !busy && !error ? (
          <p className="action-hint">No matching meetings on these pages.</p>
        ) : null}
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
        {busy ? (
          <p role="status">Loading meetings…</p>
        ) : more ? (
          <button className="quiet" onClick={more}>
            {error ? "Retry" : "Load more meetings"}
          </button>
        ) : null}
      </div>
    </section>
  );
}
export function ContextChips({ ask }: { ask: AskState }) {
  const { attached } = ask.draft;
  if (!attached.length) return null;
  return (
    <div
      className="context-chips row wrap"
      aria-label="Attached meetings"
      role="group"
    >
      {attached.map((item) => (
        <span key={item.id} className="context-chip">
          <IconFileText aria-hidden />
          <span title={item.title}>{item.title}</span>
          <button
            className="icon"
            aria-label={"Remove " + item.title}
            disabled={ask.locked}
            onClick={() => ask.attach(attached.filter((m) => m.id !== item.id))}
          >
            <IconX />
          </button>
        </span>
      ))}
    </div>
  );
}
