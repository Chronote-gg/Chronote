import { useEffect, useState } from "react";
import {
  IconArchive,
  IconBrandDiscord,
  IconLock,
  IconWorld,
} from "@tabler/icons-react";
import type { AskListing, AskThread } from "../../../src/types/desktopActions";
import { ask, actionError, declined, readWhileMounted } from "./actions";
import { displayDate, type LibraryAccount } from "./library";
import type { AskState } from "./useAsk";

const tabs = ["My chats", "Shared", "Archived"] as const;
type Mode = (typeof tabs)[number];
const audience = {
  private: { label: "Private", Icon: IconLock },
  server: { label: "Server", Icon: IconBrandDiscord },
  public: { label: "Public", Icon: IconWorld },
};
export function chatLabel(thread?: AskThread) {
  if (thread?.archived) return { label: "Archived", Icon: IconArchive };
  return audience[thread?.visibility ?? "private"];
}
type Entry = AskListing & { badge: ReturnType<typeof chatLabel> };
type Props = {
  chat: AskState;
  account: LibraryAccount;
  serverId: string;
  close: () => void;
};

async function readHistory({
  account,
  serverId,
  mode,
}: {
  account: LibraryAccount;
  serverId: string;
  mode: Mode;
}): Promise<Entry[]> {
  if (mode === "Shared") {
    const rows = await ask(account, { kind: "shared", serverId });
    return rows.map((row) => ({
      ...row,
      badge: { label: "Shared with me", Icon: IconBrandDiscord },
    }));
  }
  const library = await ask(account, { kind: "list", serverId });
  return library.threads
    .filter((t) => t.archived === (mode === "Archived"))
    .map((t) => ({ ...t, badge: chatLabel(t) }));
}

function Results({
  chat,
  close,
  account,
  serverId,
  mode,
  query,
}: Props & { mode: Mode; query: string }) {
  const [rows, setRows] = useState<Entry[]>();
  const [error, setError] = useState("");
  const [revision, retry] = useState(0);
  useEffect(() => {
    setError("");
    return readWhileMounted(
      () => readHistory({ account, serverId, mode }),
      setRows,
      (reason) => {
        setError(
          declined(reason)
            ? "These conversations are unavailable to this account."
            : actionError(
                reason,
                "Couldn’t load conversations. Check your connection.",
              ),
        );
      },
    );
  }, [account, serverId, mode, revision]);
  if (error)
    return (
      <div className="action-failure" role="alert">
        {error}
        <button className="quiet" onClick={() => retry((n) => n + 1)}>
          Retry
        </button>
      </div>
    );
  if (!rows)
    return (
      <p role="status" className="action-hint">
        Loading conversations…
      </p>
    );
  const results = rows.filter((row) =>
    row.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  if (!results.length)
    return (
      <p className="action-hint" role="status">
        {query.trim() ? "No matching conversations." : "No chats here yet."}
      </p>
    );
  const shared = mode === "Shared";
  return (
    <div className="scroll ask-picker-list">
      {results.map(({ id, title, updatedAt, badge }) => (
        <button
          key={id}
          aria-pressed={
            chat.draft.threadId === id && !!chat.draft.shared === shared
          }
          onClick={() => {
            chat.open(id, shared);
            close();
          }}
        >
          <badge.Icon aria-hidden />
          <span>
            {title}
            <small>
              {badge.label} · {displayDate(updatedAt)}
            </small>
          </span>
        </button>
      ))}
    </div>
  );
}

export function AskHistory(props: Props) {
  const [mode, setMode] = useState<Mode>("My chats");
  const [query, search] = useState("");
  const { chat, close } = props;
  return (
    <section aria-label="Chat history" className="ask-picker history-picker">
      <div className="row">
        <h1>History</h1>
        <button className="secondary-button push" onClick={close}>
          Done
        </button>
      </div>
      <div className="row history-tabs" role="group" aria-label="Conversations">
        {tabs.map((tab) => (
          <button
            key={tab}
            className="quiet"
            disabled={tab === "Shared" && chat.library?.policy === "off"}
            aria-pressed={mode === tab}
            onClick={() => {
              setMode(tab);
              search("");
            }}
          >
            {tab}
          </button>
        ))}
      </div>
      <input
        type="search"
        aria-label="Find conversation"
        value={query}
        placeholder="Search chat titles"
        onChange={(event) => search(event.currentTarget.value)}
      />
      <Results {...props} key={mode} mode={mode} query={query} />
    </section>
  );
}
