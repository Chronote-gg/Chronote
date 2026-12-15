import { LibrarySearch } from "./NotesSearch";
import { Filters } from "./MeetingFilters";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  IconAdjustmentsHorizontal,
  IconArrowRight,
  IconBrandDiscord,
  IconCheck,
  IconChevronRight,
  IconCloudOff,
  IconCloudUpload,
  IconDeviceDesktop,
  IconFileUpload,
  IconFolderOpen,
  IconHeadphones,
  IconLibrary,
  IconMessageCircleQuestion,
  IconMicrophone,
  IconRefresh,
  IconSearch,
  IconSettings,
  IconX,
} from "@tabler/icons-react";
import {
  displayDate,
  duration,
  isLive,
  noFilters,
  portalLibraryPath,
  sameMeeting,
  type Library,
  type Meeting,
  type MeetingKey,
  type Filter,
} from "./library";
import type { Recorder } from "./useRecorder";
import type { Session } from "./session";
import { PortalLink } from "./StudioParts";

type LibraryPlace = {
  key: MeetingKey;
  top: number;
  filters: boolean;
};
export type AskRoute = {
  page: "ask";
  serverId: string;
  origin?: { key: MeetingKey; title: string; fromList?: LibraryPlace };
};
export type Route =
  | AskRoute
  | { page: "recorder" | "saved" | "media" }
  | { page: "library"; restore?: LibraryPlace }
  | {
      page: "meeting";
      fromAsk?: AskRoute;
      fromList?: LibraryPlace;
      key: MeetingKey;
      eventId?: string;
      noteQuery?: string;
      visit?: number;
    };
type Props = {
  library: Library;
  session: Session;
  go: (route: Route) => void;
};
function MeetingRow({
  meeting,
  open,
  target,
}: {
  meeting: Meeting;
  open: () => void;
  target?: RefObject<HTMLButtonElement | null>;
}) {
  const live = isLive(meeting.status);
  return (
    <button className="meeting-row" ref={target} onClick={open}>
      <span
        className={"list-symbol " + (meeting.personal ? "personal" : "discord")}
      >
        {meeting.personal ? <IconDeviceDesktop /> : <IconBrandDiscord />}
      </span>
      <span className="meeting-label">
        <strong>{meeting.title}</strong>
        {meeting.captureNotice ? (
          <small className="warn">
            {meeting.status === "interrupted"
              ? "Interrupted"
              : "Partial transcript"}
          </small>
        ) : null}
        {meeting.archived ? <small>Archived</small> : null}
        <span>
          {meeting.personal
            ? "Personal"
            : meeting.serverName + " / " + meeting.channelName}
        </span>
        {meeting.summary ? (
          <span className="result-summary">{meeting.summary}</span>
        ) : null}
        {meeting.tags.length ? (
          <span className="tags">
            {meeting.tags.map((tag) => (
              <small className="tag" key={tag}>
                {tag}
              </small>
            ))}
          </span>
        ) : null}
      </span>
      <span className="row-time">
        {live ? (
          <strong className="on-air">Live</strong>
        ) : (
          <span>{displayDate(meeting.timestamp)}</span>
        )}
        <span>
          {meeting.status === "processing"
            ? "Processing"
            : duration(meeting.duration)}
        </span>
      </span>
      <IconChevronRight size={17} />
    </button>
  );
}
function ServerActions({
  session,
  serverId,
  ask,
}: {
  session: Session;
  serverId: string;
  ask?: () => void;
}) {
  const base = "/portal/server/" + encodeURIComponent(serverId);
  return (
    <div className="row wrap server-actions">
      {ask ? (
        <button className="quiet ask-shortcut" onClick={ask}>
          <IconMessageCircleQuestion />
          Ask
        </button>
      ) : (
        <PortalLink session={session} path={base + "/ask"}>
          <IconMessageCircleQuestion />
          Ask
        </PortalLink>
      )}
      <PortalLink session={session} path={base + "/library"}>
        Server library
      </PortalLink>
      <PortalLink session={session} path={base + "/settings"}>
        <IconSettings />
        Server settings
      </PortalLink>
      <PortalLink session={session} path={base + "/billing"}>
        Billing
      </PortalLink>
    </div>
  );
}
function LibraryEmpty({
  library,
  session,
}: {
  library: Library;
  session: Session;
}) {
  if (library.error || !library.enabled)
    return (
      <div className="blank">
        <IconCloudOff />
        <h2>Meeting library unavailable</h2>
        <p>
          {library.error || "Reconnect your account to allow meeting access."}
        </p>
        <div className="row wrap">
          {library.enabled ? (
            <button className="secondary-button" onClick={library.refresh}>
              Retry
            </button>
          ) : null}
          <PortalLink session={session} path="/portal/meetings">
            Open in Chronote
          </PortalLink>
        </div>
      </div>
    );
  return <NoResults library={library} />;
}

function NoResults({ library }: { library: Library }) {
  const { filter, search } = library;
  const filtered =
    filter.tags?.length ||
    filter.range !== "all" ||
    filter.attendedOnly ||
    filter.archivedOnly ||
    filter.channelId;
  return (
    <div className="blank">
      <IconHeadphones />
      <h2>
        {search.trim()
          ? "No matches in loaded meetings"
          : filtered
            ? "No meetings match these filters"
            : "No meetings here yet"}
      </h2>
      {library.page.nextCursor ? (
        <p>Load another page to keep looking.</p>
      ) : search.trim() ? (
        <p>Try a different search or choose Clear to see all meetings.</p>
      ) : filtered ? (
        <p>
          {(filter.tags?.length ?? 0) > 1
            ? "A meeting must have every tag you entered. Remove a tag or choose Clear."
            : "Change your filters or choose Clear to see all meetings."}
        </p>
      ) : (
        <p>Record a meeting or upload audio to get started.</p>
      )}
    </div>
  );
}
function LibraryResults({
  library,
  session,
  open,
  selected,
  target,
}: Pick<Props, "library" | "session"> & {
  open: (key: MeetingKey) => void;
  selected?: MeetingKey;
  target: RefObject<HTMLButtonElement | null>;
}) {
  const { loading, results, page, refresh, more } = library;
  return (
    <>
      <div className="list-caption">
        {loading
          ? "Loading meetings…"
          : results.length +
            " " +
            (results.length === 1 ? "meeting" : "meetings") +
            (page.nextCursor ? " loaded" : "")}
      </div>
      {results.map((m) => (
        <MeetingRow
          key={m.serverId + "|" + m.id}
          meeting={m}
          target={selected && sameMeeting(m, selected) ? target : undefined}
          open={() => open({ serverId: m.serverId, id: m.id })}
        />
      ))}
      {!loading && !results.length ? (
        <LibraryEmpty library={library} session={session} />
      ) : null}
      {library.error && results.length ? (
        <div role="alert" className="notice">
          {library.error}
          <button className="quiet" onClick={refresh}>
            Refresh
          </button>
        </div>
      ) : null}
      {page.nextCursor ? (
        <button
          className="secondary-button load-more"
          disabled={loading}
          onClick={more}
        >
          Load more
        </button>
      ) : null}
    </>
  );
}
function useLibraryPlace(restore?: LibraryPlace) {
  const section = useRef<HTMLElement>(null);
  const target = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (!restore || !section.current) return;
    const row = target.current;
    if (!row) {
      searchInput.current?.focus();
      return;
    }
    section.current.scrollTop = restore.top;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
  }, [restore]);
  return { section, target, searchInput };
}

export function MeetingLibrary({
  library,
  session,
  go,
  restore,
}: Props & { restore?: LibraryPlace }) {
  const { page, filter, loading, search, setSearch, refresh, reset } = library;
  const [filters, setFilters] = useState(restore?.filters ?? false);
  const { section, target, searchInput } = useLibraryPlace(restore);
  function open(key: MeetingKey) {
    go({
      page: "meeting",
      key,
      fromList: { key, filters, top: section.current?.scrollTop ?? 0 },
    });
  }
  const scope = filter.scope;
  const server =
    scope.kind === "guild"
      ? page.servers.find((s) => s.id === scope.serverId)
      : undefined;
  const name = scope.kind === "guild" ? scope.serverId : scope.kind;
  const label =
    scope.kind === "personal"
      ? "Personal meetings"
      : (server?.name ?? "My meetings");
  return (
    <section className="library-page scroll" ref={section}>
      <div className="row wrap library-title">
        <h1>{label}</h1>
        <button
          className="icon push"
          aria-label="Refresh library"
          title="Refresh"
          onClick={refresh}
          disabled={loading}
        >
          <IconRefresh />
        </button>
        <button
          className="secondary-button"
          onClick={() => go({ page: "media" })}
        >
          <IconFileUpload />
          Upload media
        </button>
      </div>
      {server ? (
        <ServerActions
          serverId={server.id}
          session={session}
          ask={
            page.actionsAvailable
              ? () => go({ page: "ask", serverId: server.id })
              : undefined
          }
        />
      ) : null}
      <div className="row search-area">
        <div className="search">
          <IconSearch />
          <input
            ref={searchInput}
            value={search}
            type="search"
            aria-label="Search loaded meetings"
            placeholder="Search loaded meetings"
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        </div>
        {page.searchAvailable ? (
          <LibrarySearch
            library={library}
            select={(result) => go({ page: "meeting", ...result })}
          />
        ) : null}
        <button
          aria-expanded={filters}
          className="quiet"
          onClick={() => setFilters((v) => !v)}
        >
          <IconAdjustmentsHorizontal />
          Filters
        </button>
        {search || filter !== noFilters ? (
          <button
            className="quiet"
            onClick={() => {
              reset();
              setFilters(false);
            }}
          >
            Clear
          </button>
        ) : null}
      </div>
      {filters ? <Filters key={name} library={library} /> : null}
      <LibraryResults
        library={library}
        session={session}
        open={open}
        selected={restore?.key}
        target={target}
      />
    </section>
  );
}

type RailProps = Props & {
  drawer: boolean;
  dismiss: RefObject<HTMLButtonElement | null>;
  current: Route;
  recorder: Recorder;
  quickOpen?: () => void;
  close: () => void;
};
function Recent({
  library,
  current,
  go,
}: {
  library: Library;
  current: Route;
  go: Props["go"];
}) {
  if (!library.recent.length) return null;
  return (
    <>
      <div className="nav-label">Recent</div>
      {library.recent.map((m) => (
        <button
          key={m.serverId + "|" + m.id}
          className="recent"
          aria-pressed={
            current.page === "meeting" && sameMeeting(current.key, m)
          }
          onClick={() => go({ page: "meeting", key: m })}
        >
          <strong>{m.title}</strong>
          <small>
            {m.personal ? "Personal" : m.serverName} ·{" "}
            {isLive(m.status) ? (
              <span className="on-air">Live</span>
            ) : (
              displayDate(m.timestamp)
            )}
          </small>
        </button>
      ))}
    </>
  );
}
function RecorderShortcut({
  recorder,
  current,
  go,
}: Pick<RailProps, "recorder" | "current" | "go">) {
  return (
    <button
      className="nav-item"
      aria-description={
        recorder.active || recorder.transfer ? "Current session" : "New session"
      }
      aria-pressed={current.page === "recorder"}
      onClick={() => go({ page: "recorder" })}
    >
      {recorder.transfer ? (
        <IconCloudUpload />
      ) : recorder.capturing ? (
        <i className="dot" />
      ) : (
        <IconMicrophone />
      )}
      <span>
        {recorder.transfer
          ? "Upload status"
          : recorder.capturing
            ? recorder.title || "Recording"
            : "Recorder"}
      </span>
      {recorder.active && current.page !== "recorder" ? (
        <IconArrowRight className="push" />
      ) : null}
    </button>
  );
}

export function Rail({
  drawer,
  library,
  session,
  go,
  current,
  recorder,
  quickOpen,
  close,
  dismiss,
}: RailProps) {
  const selected = library.filter.scope;
  function browse(scope: Filter["scope"]) {
    library.reset();
    if (scope.kind !== "all") library.change({ ...noFilters, scope });
    go({ page: "library" });
  }
  const count = recorder.saved.items.length;
  return (
    <nav className="rail" aria-label="Workspace">
      <div className="row rail-top">
        {drawer ? (
          <h1 className="nav-label">Workspace</h1>
        ) : (
          <div className="nav-label">Personal</div>
        )}
        {quickOpen ? (
          <button
            aria-label="Open meeting, Ctrl+K"
            aria-keyshortcuts="Control+k"
            className="open-shortcut push"
            title="Open meeting (Ctrl+K)"
            onClick={quickOpen}
          >
            <IconSearch />
            <kbd>Ctrl K</kbd>
          </button>
        ) : null}
        <button
          ref={dismiss}
          aria-label="Close sidebar"
          className="icon small-only push"
          onClick={close}
        >
          <IconX />
        </button>
      </div>
      <RecorderShortcut recorder={recorder} current={current} go={go} />
      <button
        className="nav-item"
        aria-pressed={current.page === "library" && selected.kind !== "guild"}
        onClick={() => browse({ kind: "all" })}
      >
        <IconLibrary />
        My meetings
      </button>
      <button
        className="nav-item"
        aria-label="Upload media"
        aria-pressed={current.page === "media"}
        onClick={() => go({ page: "media" })}
      >
        <IconFileUpload />
        Upload media
        {recorder.work === "importing" ? (
          <span className="count push">{recorder.media.percent}%</span>
        ) : recorder.media.file?.confirming ? (
          <span className="count push">Check</span>
        ) : null}
      </button>
      <button
        className="nav-item"
        aria-pressed={current.page === "saved"}
        onClick={() => go({ page: "saved" })}
      >
        <IconFolderOpen />
        Saved locally
        {count ? <span className="count push">{count}</span> : null}
      </button>
      <div className="nav-scroll scroll">
        <Recent library={library} current={current} go={go} />
        <div className="nav-label">Discord</div>
        {library.page.actionsAvailable && library.page.servers.length ? (
          <button
            className="nav-item nav-ask"
            aria-pressed={current.page === "ask"}
            onClick={() =>
              go({
                page: "ask",
                serverId:
                  selected.kind === "guild"
                    ? selected.serverId
                    : library.page.servers[0].id,
              })
            }
          >
            <IconMessageCircleQuestion />
            Ask Chronote
          </button>
        ) : null}
        {library.page.servers.map((s) => (
          <button
            key={s.id}
            className="nav-item"
            aria-pressed={
              current.page === "library" &&
              selected.kind === "guild" &&
              selected.serverId === s.id
            }
            onClick={() => browse({ kind: "guild", serverId: s.id })}
          >
            <IconBrandDiscord />
            <span>{s.name}</span>
            {selected.kind === "guild" && selected.serverId === s.id ? (
              <IconCheck className="push" />
            ) : null}
          </button>
        ))}
        <PortalLink session={session} path="/portal/select-server">
          Manage servers
        </PortalLink>
      </div>
      <div className="rail-foot">
        <PortalLink
          session={session}
          path={
            current.page === "library"
              ? portalLibraryPath(library.filter, library.search)
              : "/portal/meetings"
          }
          label="Open Chronote meetings"
        >
          Open Chronote meetings
        </PortalLink>
      </div>
    </nav>
  );
}
