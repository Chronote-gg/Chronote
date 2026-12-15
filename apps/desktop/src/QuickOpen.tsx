import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import {
  IconArrowBack,
  IconBrandDiscord,
  IconDeviceDesktop,
  IconLink,
  IconSearch,
} from "@tabler/icons-react";
import {
  destinations,
  looksLikeLink,
  meetingForCall,
  type LinkedCall,
  type Destination,
} from "./destinations";
import { NotesSearch, SearchNotesButton } from "./NotesSearch";
import { Dialog, PortalLink } from "./StudioParts";
import type { Session } from "./session";
import { libraryError, noFilters, readMeetings, type Library } from "./library";
import "./quickOpen.css";

export function useQuickOpen(enabled: boolean) {
  const [visible, setVisible] = useState(false);
  const [visit, setVisit] = useState(0);
  useEffect(() => {
    if (!enabled) {
      setVisible(false);
      return;
    }
    const shortcut = (e: globalThis.KeyboardEvent) => {
      if (
        !e.ctrlKey ||
        e.key.toLowerCase() !== "k" ||
        e.altKey ||
        e.shiftKey ||
        e.isComposing ||
        e.defaultPrevented ||
        document.querySelector("dialog[open]")
      )
        return;
      e.preventDefault();
      setVisible(true);
    };
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [enabled]);
  return {
    enabled,
    visit,
    visible: enabled && visible,
    show: () => setVisible(true),
    close: () => setVisible(false),
    selected() {
      setVisible(false);
      setVisit((n) => n + 1);
    },
  };
}

type Props = {
  library: Library;
  session: Session;
  close: () => void;
  select: (
    result: Pick<Destination, "key" | "eventId"> & { noteQuery?: string },
  ) => void;
};

function CallLookup({
  id,
  call,
  account,
  session,
  select,
}: Pick<Props, "session" | "select"> & {
  id: string;
  call: LinkedCall;
  account: Library["account"];
}) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState(
    "Find this call in the server’s recent meetings.",
  );
  async function find(form: HTMLFormElement) {
    if (pending) return;
    setPending(true);
    setMessage("Checking recent meetings…");
    try {
      const page = await readMeetings(account, "browse", {
        ...noFilters,
        scope: { kind: "guild", serverId: call.serverId },
        includeArchived: true,
        timeZoneOffsetMinutes: new Date().getTimezoneOffset(),
      });
      // A different link or a closed picker removes this form.
      if (!form.isConnected) return;
      const match = meetingForCall(page.meetings, call);
      if (match) select({ key: { serverId: match.serverId, id: match.id } });
      else
        setMessage(
          "We couldn’t find this call in recent meetings. Try opening the link in your browser.",
        );
    } catch (error) {
      setMessage(libraryError(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <form
      className="call-lookup"
      id={id}
      onSubmit={(event) => {
        event.preventDefault();
        void find(event.currentTarget);
      }}
    >
      <p role="status">{message}</p>
      <div className="row">
        <button type="submit" className="primary" disabled={pending}>
          {pending ? "Finding call…" : "Find in Desktop"}
        </button>
        <PortalLink session={session} path={call.path}>
          Open live meeting in browser
        </PortalLink>
      </div>
    </form>
  );
}

export function QuickOpen({ library, session, close, select }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const callForm = useId();
  const [value, setValue] = useState("");
  const [active, setActive] = useState(0);
  const [remote, setRemote] = useState(false);
  const { rows, message, call } = destinations(
    value,
    session.endpoints.portal,
    library,
  );
  const index = Math.min(active, rows.length - 1);
  const selectedId = index < 0 ? undefined : listId + "-" + index;
  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    if (selectedId)
      document.getElementById(selectedId)?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);
  function handleKey(e: KeyboardEvent<HTMLInputElement>) {
    if (!rows.length || e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      select(rows[index]);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setActive(
        (index + rows.length + (e.key === "ArrowDown" ? 1 : -1)) % rows.length,
      );
    }
  }
  if (remote && library.page.searchAvailable)
    return (
      <NotesSearch
        library={library}
        initial={value}
        close={close}
        select={select}
      />
    );
  return (
    <Dialog title="Open meeting" close={close}>
      <div className="quick-open">
        <div className="search">
          <IconSearch />
          <input
            type="text"
            ref={input}
            autoComplete="off"
            spellCheck={false}
            role="combobox"
            aria-label="Find or paste a meeting link"
            form={call ? callForm : undefined}
            aria-controls={listId}
            aria-expanded={rows.length > 0}
            aria-autocomplete="list"
            aria-activedescendant={selectedId}
            placeholder="Find a meeting or paste a link"
            value={value}
            onChange={(e) => {
              setValue(e.currentTarget.value);
              setActive(0);
            }}
            onKeyDown={handleKey}
          />
        </div>
        <div
          className="choices scroll"
          id={listId}
          role="listbox"
          aria-label="Loaded meetings"
        >
          {rows.map((row, i) => (
            <button
              key={row.key.serverId + "|" + row.key.id}
              role="option"
              id={listId + "-" + i}
              aria-selected={index === i}
              tabIndex={-1}
              onClick={() => select(row)}
            >
              {row.personal === undefined ? (
                <IconLink />
              ) : row.personal ? (
                <IconDeviceDesktop />
              ) : (
                <IconBrandDiscord />
              )}
              <span>
                <strong>{row.title}</strong>
                <small>{row.subtitle}</small>
              </span>
              {row.live ? <small className="on-air">Live</small> : null}
              {index === i ? <IconArrowBack aria-hidden /> : null}
            </button>
          ))}
        </div>
        {rows.length ? (
          <small className="quick-help">
            ↑ ↓ to choose · Enter to open · Esc to close
          </small>
        ) : call ? (
          <CallLookup
            key={call.path}
            id={callForm}
            call={call}
            account={library.account}
            session={session}
            select={select}
          />
        ) : (
          <p role="status">{message}</p>
        )}
        {library.page.searchAvailable &&
        value.trim() &&
        !looksLikeLink(value) ? (
          <SearchNotesButton open={() => setRemote(true)} />
        ) : null}
      </div>
    </Dialog>
  );
}
