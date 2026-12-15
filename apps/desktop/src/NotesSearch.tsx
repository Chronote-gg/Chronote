import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  IconChevronRight,
  IconFileSearch,
  IconSearch,
} from "@tabler/icons-react";
import type {
  DesktopMeetingRequests,
  DesktopNoteHit,
  DesktopNoteResults,
} from "../../../src/types/desktopMeetings";
import {
  displayDate,
  libraryError,
  readMeetings,
  type Library,
  type MeetingKey,
} from "./library";
import { WorkspaceSelect } from "./MeetingFilters";
import { looksLikeLink } from "./destinations";
import { useTextHighlights } from "./textHighlights";
import { Dialog } from "./StudioParts";
import "./notesSearch.css";

type Search = DesktopMeetingRequests["search"];
type Select = (result: { key: MeetingKey; noteQuery?: string }) => void;
type Props = {
  library: Library;
  initial: string;
  select: Select;
  close: () => void;
};

export function SearchNotesButton({ open }: { open: () => void }) {
  return (
    <button className="quiet search-notes" onClick={open}>
      <IconFileSearch /> Search notes
    </button>
  );
}

function mergeResults(
  previous: DesktopNoteResults | undefined,
  page: DesktopNoteResults,
): DesktopNoteResults {
  if (!previous) return page;
  const hits = new Map<string, DesktopNoteHit>();
  for (const hit of [...previous.hits, ...page.hits])
    hits.set(JSON.stringify([hit.key.serverId, hit.key.id]), hit);
  return {
    hits: [...hits.values()],
    nextCursor: page.nextCursor,
    partial: previous.partial || page.partial,
    keywordOnly: previous.keywordOnly || page.keywordOnly,
  };
}

function searchError(reason: unknown) {
  if (reason === "invalid_request")
    return "That search expired. Search again to start over.";
  if (reason === "rate_limited") return libraryError(reason);
  if (reason === "meeting_unavailable")
    return "That workspace is no longer available. Choose another one.";
  return "Couldn’t search saved notes. Check your connection or try again later.";
}

function useNotesSearch(library: Library, initial: string) {
  const { scope, archivedOnly, includeArchived } = library.filter;
  const [request, setRequest] = useState<Search>({
    text: looksLikeLink(initial) ? "" : initial,
    scope,
    includeArchived: archivedOnly || Boolean(includeArchived),
  });
  const [results, setResults] = useState<DesktopNoteResults>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  const text = request.text.trim();
  const allowed = Boolean(text) && text.length <= 256 && !looksLikeLink(text);
  function change(update: Partial<Search>) {
    version.current++;
    setRequest({ ...request, ...update });
    setResults(undefined);
    setBusy(false);
    setError("");
  }
  async function search(cursor?: string) {
    if (!allowed || busy) return;
    const id = ++version.current;
    setBusy(true);
    setError("");
    if (!cursor) setResults(undefined);
    try {
      const page = await readMeetings(library.account, "search", {
        ...request,
        text,
        cursor,
      });
      if (id === version.current)
        setResults(mergeResults(cursor ? results : undefined, page));
    } catch (reason) {
      if (id !== version.current) return;
      setError(searchError(reason));
      setResults(undefined);
    } finally {
      if (id === version.current) setBusy(false);
    }
  }
  return { request, results, error, busy, allowed, change, search };
}

const NoteExcerpt = lazy(() =>
  import("./NotesBody").then(
    (module) => ({ default: module.NoteExcerpt }),
    () => ({ default: () => <span>Preview unavailable</span> }),
  ),
);

function SearchResults({
  page,
  text,
  load,
  busy,
  select,
}: {
  page: DesktopNoteResults;
  text: string;
  load: (cursor: string) => void;
  busy: boolean;
  select: Select;
}) {
  const { hits, nextCursor, partial, keywordOnly } = page;
  const { content } = useTextHighlights("result-match", text, hits);
  const count = hits.length;
  const label = count
    ? count + (count === 1 ? " result" : " results")
    : "No matches";
  const message = partial ? "Results may be incomplete." : "";
  return (
    <>
      <small role="status">
        {label}. {keywordOnly ? "Keyword matches only. " : ""}
        {message}
      </small>
      <div ref={content} className="note-results scroll">
        {hits.map(({ key, title, source, startedAt, archived, excerpt }) => (
          <button
            key={JSON.stringify([key.serverId, key.id])}
            onClick={() =>
              select({
                key,
                noteQuery: excerpt.toLowerCase().includes(text.toLowerCase())
                  ? text
                  : undefined,
              })
            }
          >
            <span>
              <strong>{title}</strong>
              <small>
                {source} · {displayDate(startedAt)}
                {archived ? " · Archived" : ""}
              </small>
              {excerpt ? (
                <span className="excerpt">
                  <NoteExcerpt text={excerpt} />
                </span>
              ) : null}
            </span>
            <IconChevronRight />
          </button>
        ))}
        {nextCursor ? (
          <button
            className="quiet more"
            disabled={busy}
            onClick={() => load(nextCursor)}
          >
            Load more results
          </button>
        ) : null}
      </div>
    </>
  );
}

export function LibrarySearch({
  library,
  select,
}: Pick<Props, "library" | "select">) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SearchNotesButton open={() => setOpen(true)} />
      {open ? (
        <NotesSearch
          library={library}
          initial={library.search}
          select={select}
          close={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

export function NotesSearch({ library, initial, close, select }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const { request, results, error, busy, allowed, change, search } =
    useNotesSearch(library, initial);
  useEffect(() => input.current?.focus(), []);
  return (
    <Dialog title="Search meeting notes" close={close}>
      <div className="notes-search">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void search();
          }}
        >
          <div className="row">
            <div className="search">
              <IconSearch />
              <input
                ref={input}
                type="search"
                maxLength={256}
                value={request.text}
                autoComplete="off"
                spellCheck={false}
                aria-label="Search saved titles, summaries and notes"
                placeholder="Words or topics"
                onKeyDown={(e) => {
                  if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  close();
                }}
                onChange={(e) => change({ text: e.currentTarget.value })}
              />
            </div>
            <button
              className="primary"
              type="submit"
              disabled={!allowed || busy}
            >
              Search
            </button>
          </div>
          <div className="row criteria">
            <WorkspaceSelect
              servers={library.page.servers}
              label="Search workspace"
              value={request.scope}
              change={(scope) => change({ scope })}
            />
            <label>
              <input
                type="checkbox"
                checked={request.includeArchived}
                onChange={(e) =>
                  change({ includeArchived: e.currentTarget.checked })
                }
              />{" "}
              Include archived
            </label>
          </div>
        </form>
        {results ? (
          <Suspense fallback={<small role="status">Opening results…</small>}>
            <SearchResults
              page={results}
              text={request.text.trim()}
              busy={busy}
              load={search}
              select={select}
            />
          </Suspense>
        ) : (
          <small>
            Search saved titles, summaries and notes from all dates. Pressing
            Search sends these words to Chronote’s search provider.
          </small>
        )}
        {busy ? <small role="status">Searching notes…</small> : null}
        {error ? <p role="alert">{error}</p> : null}
        {looksLikeLink(request.text) ? (
          <p role="alert">Use Ctrl+K to open a meeting link.</p>
        ) : null}
      </div>
    </Dialog>
  );
}
