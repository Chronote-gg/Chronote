import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import {
  IconArrowRight,
  IconLayoutSidebar,
  IconLock,
  IconMenu2,
  IconMinus,
  IconPin,
  IconPinnedOff,
  IconSettings,
  IconSquare,
  IconX,
} from "@tabler/icons-react";
import chronoteIconSrc from "../src-tauri/icons/64x64.png";
import { DesktopUpdates, useDesktopUpdates } from "./DesktopUpdates";
import { DesktopSettings } from "./DesktopSettings";
import { Dialog, Notice } from "./StudioParts";
import { MeetingLibrary, Rail, type Route } from "./MeetingLibrary";
import type { AskDrafts } from "./useAsk";
import { QuickOpen, useQuickOpen } from "./QuickOpen";
import { MediaImport } from "./MediaImport";
import {
  RecorderUnavailable,
  TransferPage,
  TransferStrip,
} from "./TransferStatus";
import { Ready, RecordingDock, RecordingStudio } from "./RecordingStudio";
import { SavedRecordings } from "./SavedRecordings";
import { useLocalCaptions, type LocalPreview } from "./LocalCaptions";
import {
  meetingSource,
  sameMeeting,
  useLibrary,
  type Library,
} from "./library";
import { useSession, type Session } from "./session";
import { useRecorder, type Recorder } from "./useRecorder";
import { invoke } from "./desktopBridge";

type Layout = "Studio" | "Focus" | "Compact";
type ShellProps = { recorder: Recorder; session: Session };
function drag(event: MouseEvent<HTMLElement>) {
  if (event.button !== 0) return;
  if (
    event.target instanceof Element &&
    event.target.closest("button,input,select,a,textarea,label")
  )
    return;
  void invoke("start_window_drag").catch(() => undefined);
}
const layoutKey = "chronote:layout";
function savedLayout(): Layout {
  const previous = window.sessionStorage.getItem(layoutKey);
  return previous === "Compact" || previous === "Focus" ? previous : "Studio";
}

function useWindowLayout(mode: Layout, onError: (message: string) => void) {
  const [pinned, setPinned] = useState<boolean>();
  useEffect(() => {
    let active = true;
    window.sessionStorage.setItem(layoutKey, mode);
    const compact = mode === "Compact";
    setPinned(undefined);
    void invoke<boolean>("set_compact_window", { compact })
      .then((value) => {
        if (active) setPinned(value);
      })
      .catch(() => {
        if (!active) return;
        setPinned(false);
        onError(
          compact
            ? "Could not resize the window. You can still use the compact view."
            : "Could not restore the window size.",
        );
      });
    return () => {
      active = false;
    };
  }, [mode, onError]);
  return { pinned, setPinned, onError };
}

function CompactPin({
  pinned,
  setPinned,
  onError,
}: ReturnType<typeof useWindowLayout>) {
  const [saving, setSaving] = useState(false);
  const label = pinned ? "Unpin window" : "Keep on top";
  async function toggle() {
    setSaving(true);
    try {
      await invoke("pin_compact_window", { pinned: !pinned });
      setPinned(!pinned);
    } catch {
      onError("Could not change whether Compact stays on top.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <button
      className="icon pin"
      title={label}
      aria-label={label}
      aria-pressed={pinned}
      onClick={toggle}
      disabled={saving || pinned === undefined}
    >
      {pinned ? <IconPinnedOff /> : <IconPin />}
    </button>
  );
}

function useSidebar(layout: Layout) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current;
    const narrow = window.matchMedia("(max-width: 840px)");
    const resized = () => {
      if (layout === "Studio" && !narrow.matches) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector("dialog[open]")
      )
        close();
    };
    resized();
    dismiss.current?.focus({ preventScroll: true });
    document.addEventListener("keydown", onKey);
    narrow.addEventListener("change", resized);
    return () => {
      document.removeEventListener("keydown", onKey);
      narrow.removeEventListener("change", resized);
      button?.focus({ preventScroll: true });
    };
  }, [open, close, layout]);
  return {
    open,
    trigger,
    dismiss,
    close,
    toggle: () => setOpen((value) => !value),
  };
}

function Titlebar({
  recorder,
  session,
  layout,
  pin,
  select,
  sidebar,
  settings,
}: ShellProps & {
  layout: Layout;
  pin: ReturnType<typeof useWindowLayout>;
  select: (mode: Layout) => void;
  sidebar: ReturnType<typeof useSidebar>;
  settings: () => void;
}) {
  const command = (name: string) =>
    void invoke(name).catch(() => recorder.setIssue("Window action failed."));
  return (
    <header className="desktop-titlebar" onMouseDown={drag}>
      {session.user ? (
        <button
          className={"icon " + (layout === "Studio" ? "small-only" : "")}
          ref={sidebar.trigger}
          aria-expanded={sidebar.open}
          aria-label={sidebar.open ? "Hide sidebar" : "Show sidebar"}
          onClick={sidebar.toggle}
        >
          <IconMenu2 />
        </button>
      ) : null}
      <div className="brand">
        <img src={chronoteIconSrc} alt="" draggable={false} />
        <strong>Chronote</strong>
      </div>
      <div className="titlebar-actions">
        {session.user ? (
          <>
            <span className="account-label" title={session.user.username}>
              Signed in as {session.user.username}
            </span>
            <label className="layout-picker">
              <IconLayoutSidebar size={17} />
              <select
                aria-label="Layout"
                value={layout}
                onChange={(e) => {
                  const mode = e.currentTarget.value;
                  if (
                    mode === "Studio" ||
                    mode === "Focus" ||
                    mode === "Compact"
                  )
                    select(mode);
                }}
              >
                <option>Studio</option>
                <option>Focus</option>
                <option>Compact</option>
              </select>
            </label>
          </>
        ) : null}
        {layout === "Compact" ? <CompactPin {...pin} /> : null}
        <button
          className="icon gear"
          title="Settings"
          aria-label="Settings"
          onClick={settings}
          disabled={session.busy || recorder.busy || recorder.active}
        >
          <IconSettings />
        </button>
        <div className="window-controls" aria-label="Window controls">
          <button
            title="Minimize"
            aria-label="Minimize window"
            onClick={() => command("minimize_window")}
          >
            <IconMinus />
          </button>
          <button
            title="Maximize or restore"
            aria-label="Maximize or restore window"
            onClick={() => command("toggle_maximize_window")}
          >
            <IconSquare />
          </button>
          <button
            title="Close"
            className="close-window"
            aria-label="Close window"
            onClick={recorder.close}
          >
            <IconX />
          </button>
        </div>
      </div>
    </header>
  );
}

function SignIn({ session }: { session: Session }) {
  const waiting = session.waiting === "sign-in";
  return (
    <section className="welcome scroll">
      <div className="welcome-content">
        <img src={chronoteIconSrc} alt="" width={56} height={56} />
        <h1>{waiting ? "Check your browser" : "Sign in to record"}</h1>
        <p>
          {waiting
            ? "Choose Connect in the Chronote tab. If you closed the tab, cancel here and sign in again."
            : "Capture your microphone and computer audio, then find the transcript and notes in My meetings."}
        </p>
        <button
          className={waiting ? "secondary-button" : "primary"}
          onClick={
            waiting
              ? () => void session.cancelApproval("sign-in")
              : session.login
          }
          disabled={session.busy && !waiting}
        >
          {waiting ? "Cancel sign-in" : "Sign in with Chronote"}
          {waiting ? <IconX /> : <IconArrowRight />}
        </button>
        <small role="status">
          <IconLock size={14} />
          {waiting
            ? "Waiting for your browser…"
            : "Confirm the connection in your browser."}
        </small>
      </div>
    </section>
  );
}

type MainProps = ShellProps & {
  route: Route;
  go: (next: Route) => void;
  library: Library;
  captions: LocalPreview;
};
function ReaderUnavailable({ back }: { back: () => void }) {
  return (
    <div className="blank">
      <div role="alert">
        <h2>Couldn’t load the meeting reader</h2>
      </div>
      <p>Finish recording and uploading before restarting Desktop.</p>
      <button className="secondary-button" onClick={back}>
        Back to meetings
      </button>
    </div>
  );
}

const MeetingView = lazy(() =>
  import("./MeetingView").then(
    (module) => ({ default: module.MeetingView }),
    () => ({ default: ReaderUnavailable }),
  ),
);

const AskWorkspace = lazy(() =>
  import("./AskWorkspace").then(
    (module) => ({ default: module.AskWorkspace }),
    () => ({ default: ReaderUnavailable }),
  ),
);
function Page({ session, recorder, route, go, library, captions }: MainProps) {
  const [drafts] = useState<AskDrafts>(() => new Map());
  switch (route.page) {
    case "saved":
      return <SavedRecordings recorder={recorder} session={session} full />;
    case "media":
      return (
        <MediaImport
          session={session}
          recorder={recorder}
          open={(key) => go({ page: "meeting", key })}
        />
      );
    case "library":
      return (
        <MeetingLibrary
          session={session}
          library={library}
          go={go}
          restore={route.restore}
        />
      );
    case "ask":
      return library.accessError ? (
        <MeetingLibrary session={session} library={library} go={go} />
      ) : (
        <Suspense
          fallback={
            <div role="status" className="blank">
              Opening Ask…
            </div>
          }
        >
          <AskWorkspace
            key={JSON.stringify([route.serverId, route.origin?.key.id])}
            session={session}
            library={library}
            route={route}
            drafts={drafts}
            recording={recorder.active || recorder.busy}
            go={go}
            back={() =>
              go(
                route.origin
                  ? {
                      page: "meeting",
                      key: route.origin.key,
                      fromList: route.origin.fromList,
                    }
                  : { page: "library" },
              )
            }
          />
        </Suspense>
      );
    case "meeting":
      return library.accessError ? (
        <MeetingLibrary session={session} library={library} go={go} />
      ) : (
        <Suspense
          fallback={
            <div role="status" className="blank">
              Opening meeting…
            </div>
          }
        >
          <MeetingView
            key={JSON.stringify([
              route.key.serverId,
              route.key.id,
              route.visit,
            ])}
            eventId={route.eventId}
            noteQuery={route.noteQuery}
            session={session}
            account={library.account}
            item={route.key}
            source={meetingSource(library, route.key)}
            recording={recorder.active || recorder.busy}
            servers={library.page.servers}
            fromAsk={Boolean(route.fromAsk)}
            openAsk={(title) =>
              go({
                page: "ask",
                serverId: route.key.serverId,
                origin: { key: route.key, title, fromList: route.fromList },
              })
            }
            back={() =>
              go(route.fromAsk ?? { page: "library", restore: route.fromList })
            }
          />
        </Suspense>
      );
    case "recorder":
      if (recorder.statusUnavailable)
        return <RecorderUnavailable retry={recorder.checkRecorder} />;
      if (recorder.transfer)
        return (
          <TransferPage
            phase={recorder.transfer}
            title={recorder.title}
            onError={recorder.setIssue}
          />
        );
      return recorder.capturing ? (
        <RecordingStudio recorder={recorder} captions={captions} />
      ) : (
        <Ready
          recorder={recorder}
          session={session}
          open={(key) => go({ page: "meeting", key })}
        />
      );
  }
}

function closePrompt(recorder: Recorder, canStop: boolean) {
  if (recorder.work === "starting")
    return [
      "Starting recording",
      "Keep Chronote open until the recorder starts.",
    ];
  if (recorder.work === "stopping")
    return [
      "Stopping recording",
      "Keep Chronote open until both audio inputs stop and the upload finishes.",
    ];
  if (recorder.initializing && !recorder.work)
    return [
      "Checking the recorder",
      "A recording or upload may still be running. Check the recorder before closing Chronote.",
    ];
  if (canStop)
    return [
      "Recording in progress",
      "Keep recording, or stop and upload before closing Chronote.",
    ];
  return [
    "Finishing your upload",
    "Keep Chronote open while the upload finishes. You can minimize this window.",
  ];
}

function CloseGuard({
  recorder,
  stop,
}: {
  recorder: Recorder;
  stop: () => void;
}) {
  const close = () => recorder.setCloseBlocked(false);
  const canStop = recorder.active && !recorder.busy;
  const [title, message] = closePrompt(recorder, canStop);
  return (
    <Dialog title={title} close={close}>
      <p>{message}</p>
      <div className="row wrap setting-actions">
        <button className="secondary-button" onClick={close}>
          {canStop ? "Keep recording" : "Got it"}
        </button>
        {canStop ? (
          <button className="record-button recording push" onClick={stop}>
            Stop and upload
          </button>
        ) : null}
      </div>
    </Dialog>
  );
}

function WorkspaceNotices({ recorder, session }: ShellProps) {
  return (
    <>
      {session.warning ? (
        <Notice close={() => session.setWarning(null)}>
          {session.warning}
        </Notice>
      ) : null}
      {recorder.issue ? (
        <Notice close={() => recorder.setIssue(null)}>{recorder.issue}</Notice>
      ) : null}
      {recorder.limit ? <Notice>{recorder.limit}</Notice> : null}
    </>
  );
}

function useStudio(session: Session) {
  const userId = session.user?.id ?? "";
  const recorder = useRecorder(session.endpoints.api, userId);
  const { job } = recorder.upload;
  const captions = useLocalCaptions(
    recorder.capturing ? recorder.recording.startedAt : undefined,
  );
  const library = useLibrary(
    { apiBaseUrl: session.endpoints.api, userId },
    Boolean(session.user?.scopes.includes("meetings:read")),
    job?.status === "complete" ? job.uploadId : undefined,
  );
  const quick = useQuickOpen(
    library.enabled && !library.accessError && !recorder.busy && !session.busy,
  );
  return { recorder, captions, library, quick };
}

function useWorkspaceNavigation(recorder: Recorder, closeDrawer: () => void) {
  const [route, setRoute] = useState<Route>({ page: "recorder" });
  const { work, capturing, transfer } = recorder;
  const away = route.page !== "recorder";
  const [followUpload, setFollowUpload] = useState(false);
  const showTransfer = away && (Boolean(transfer) || followUpload);
  function go(next: Route) {
    const { link, processing } = recorder.upload;
    const opened =
      next.page === "meeting" && link && sameMeeting(link, next.key);
    if (next.page === "recorder" || opened) setFollowUpload(false);
    else if (!away) setFollowUpload(Boolean(transfer) || processing);
    closeDrawer();
    setRoute(next);
  }
  function stop() {
    go({ page: "recorder" });
    void recorder.stop();
  }
  useEffect(() => {
    if (work === "stopping" || work === "retrying") {
      closeDrawer();
      setRoute({ page: "recorder" });
    }
  }, [work, closeDrawer]);

  const dock = capturing ? "capture" : showTransfer ? "transfer" : null;
  return { route, go, stop, dock, clearUpload: () => setFollowUpload(false) };
}

function WorkspaceDock({
  navigation,
  recorder,
  library,
}: {
  navigation: ReturnType<typeof useWorkspaceNavigation>;
  recorder: Recorder;
  library: Library;
}) {
  const { route, go, stop, dock, clearUpload } = navigation;
  if (!dock) return null;
  return (
    <div className="dock-frame">
      {dock === "transfer" ? (
        <TransferStrip
          phase={recorder.transfer}
          upload={recorder.upload}
          canRead={library.enabled && !library.accessError}
          dismiss={clearUpload}
          open={(key) =>
            go(key ? { page: "meeting", key } : { page: "recorder" })
          }
        />
      ) : (
        <RecordingDock
          recorder={recorder}
          away={route.page !== "recorder"}
          returnToRecording={() => go({ page: "recorder" })}
          stop={stop}
        />
      )}
    </div>
  );
}

function Workspace({
  session,
  updates,
}: {
  session: Session;
  updates: ReturnType<typeof useDesktopUpdates>;
}) {
  const [layout, setLayout] = useState<Layout>(savedLayout);
  const sidebar = useSidebar(layout);
  const { open: drawer, close: closeDrawer } = sidebar;
  const [settings, setSettings] = useState(false);
  const [updateTarget, setUpdateTarget] = useState<HTMLDivElement | null>(null);
  const { recorder, captions, library, quick } = useStudio(session);
  const { active } = recorder;
  const navigation = useWorkspaceNavigation(recorder, closeDrawer);
  const { route, go, stop, dock } = navigation;
  const ready = Boolean(session.user);
  const mode = ready ? layout : "Studio";
  const pin = useWindowLayout(mode, recorder.setIssue);
  return (
    <main
      className="app-shell"
      data-layout={mode}
      data-open={drawer}
      data-docked={Boolean(dock)}
    >
      <Titlebar
        session={session}
        recorder={recorder}
        layout={mode}
        pin={pin}
        select={(value) => {
          setLayout(value);
          closeDrawer();
        }}
        sidebar={sidebar}
        settings={() => setSettings(true)}
      />
      <DesktopUpdates
        updates={updates}
        blocked={recorder.busy || session.busy || active}
        target={updateTarget}
      />
      <WorkspaceNotices recorder={recorder} session={session} />
      {ready ? (
        <div className="workspace">
          {mode === "Studio" || drawer ? (
            <>
              {drawer ? (
                <button
                  className="scrim"
                  aria-label="Dismiss sidebar"
                  tabIndex={-1}
                  onClick={closeDrawer}
                />
              ) : null}
              <Rail
                drawer={drawer}
                current={route}
                quickOpen={quick.enabled ? quick.show : undefined}
                library={library}
                session={session}
                go={go}
                recorder={recorder}
                dismiss={sidebar.dismiss}
                close={closeDrawer}
              />
            </>
          ) : null}
          <div className="stage" inert={drawer}>
            <Page
              route={route}
              go={go}
              library={library}
              recorder={recorder}
              session={session}
              captions={captions}
            />
          </div>
          <WorkspaceDock
            navigation={navigation}
            recorder={recorder}
            library={library}
          />
        </div>
      ) : (
        <SignIn session={session} />
      )}
      {quick.visible ? (
        <QuickOpen
          library={library}
          session={session}
          close={quick.close}
          select={({ key, eventId, noteQuery }) => {
            quick.selected();
            go({
              page: "meeting",
              key,
              eventId,
              noteQuery,
              visit: quick.visit + 1,
            });
          }}
        />
      ) : null}
      {settings ? (
        <DesktopSettings
          updateRef={setUpdateTarget}
          audio={recorder.audio}
          session={session}
          locked={recorder.busy || active}
          close={() => setSettings(false)}
        />
      ) : null}
      {recorder.closeBlocked ? (
        <CloseGuard recorder={recorder} stop={stop} />
      ) : null}
    </main>
  );
}

export default function App() {
  const session = useSession();
  const updates = useDesktopUpdates();
  if (session.restoring)
    return (
      <main className="app-shell">
        <div className="blank" role="status">
          Opening Chronote…
        </div>
      </main>
    );
  return (
    <Workspace
      updates={updates}
      session={session}
      key={session.endpoints.api + "|" + (session.user?.id ?? "")}
    />
  );
}
