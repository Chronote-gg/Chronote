import { type MouseEvent, useEffect, useRef, useState } from "react";
import { DesktopTitleBar } from "./DesktopTitleBar";
import { RecentUpload, type UploadJob } from "./RecentUpload";
import { DesktopUpdates } from "./DesktopUpdates";
import { formatError, invoke } from "./desktopBridge";
import { RecorderPanel, type SourceSignal } from "./RecorderPanel";
import {
  RetainedRecordingCard,
  type RetainedRecording,
  type RetainedRecordingAction,
} from "./RetainedRecordingCard";

type DesktopUser = {
  id: string;
  username: string;
  avatar?: string | null;
  scopes: string[];
};

type AudioDevice = {
  id: string;
  name: string;
  direction: "input" | "output";
  isDefaultCommunications: boolean;
};

type RecordingStatus = {
  isRecording: boolean;
  startedAt?: string;
};

type RecordingSourceSignal = {
  sourceId: string;
  kind: string;
  label: string;
  peakLevel: number;
  rmsLevel: number;
  sampleCount: number;
  updatedAtEpochMs: number;
};

type RecordingLimitReached = {
  sourceId: string;
  limitMillis: number;
};

type LoginResult = {
  user: DesktopUser;
  sessionPersisted: boolean;
  persistenceWarning?: string;
};

type UploadResult = {
  job: UploadJob;
};

const DEFAULT_API_BASE_URL =
  import.meta.env.VITE_DESKTOP_API_BASE_URL ||
  (import.meta.env.DEV ? "http://127.0.0.1:3001" : "https://api.chronote.gg");
const DEFAULT_PORTAL_BASE_URL =
  import.meta.env.VITE_DESKTOP_PORTAL_BASE_URL ||
  (import.meta.env.DEV ? "http://127.0.0.1:5173" : "https://chronote.gg");
const SIGNAL_STALE_MS = 2000;
const SILENCE_RMS_THRESHOLD = 0.01;
const UPLOAD_STATUS_POLL_MS = 2000;
const COMPLETE_WITHOUT_LINK_POLL_TIMEOUT_MS = 30_000;
const RECORDING_SIGNAL_EVENT = "recording-source-signal";
const RECORDING_LIMIT_EVENT = "recording-limit-reached";
const parseTags = (value: string) =>
  value
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 20);

const formatLimitHours = (limitMillis: number) => {
  const hours = limitMillis / (60 * 60 * 1000);
  const rounded = Number.isInteger(hours) ? hours : Math.round(hours * 10) / 10;
  return `${rounded} hour${rounded === 1 ? "" : "s"}`;
};

function openMeetingUrl(portalBaseUrl: string, job: UploadJob) {
  if (job.status === "paused") return undefined;
  if (!job.meetingGuildId || !job.channelIdTimestamp) return undefined;
  const base = portalBaseUrl.replace(/\/$/, "");
  return `${base}/portal/meetings/${encodeURIComponent(
    job.meetingGuildId,
  )}/${encodeURIComponent(job.channelIdTimestamp)}`;
}

function getDeviceLabel(
  devices: AudioDevice[],
  selectedId: string,
  fallback: string,
) {
  if (!selectedId) return fallback;
  return devices.find((device) => device.id === selectedId)?.name ?? fallback;
}

function sourceStatus(
  devicesLoaded: boolean,
  hasDevice: boolean,
  isRecording: boolean,
  signal?: RecordingSourceSignal,
): SourceSignal["status"] {
  if (!devicesLoaded) return "checking";
  if (!hasDevice) return "unavailable";
  if (!isRecording) return "ready";
  if (!signal || !(signal.sampleCount > 0)) return "checking";
  const stale = Date.now() - signal.updatedAtEpochMs > SIGNAL_STALE_MS;
  return stale || (signal.rmsLevel ?? 0) < SILENCE_RMS_THRESHOLD
    ? "silent"
    : "recording";
}

function buildSourceSignal(
  source: Pick<SourceSignal, "id" | "label">,
  detail: string,
  devicesLoaded: boolean,
  hasDevice: boolean,
  isRecording: boolean,
  signal?: RecordingSourceSignal,
): SourceSignal {
  const level = signal ? Math.max(0, Math.min(1, signal.peakLevel)) : null;
  const status = sourceStatus(devicesLoaded, hasDevice, isRecording, signal);

  return {
    ...source,
    detail,
    level,
    status,
  };
}

export default function App() {
  const [apiBaseUrl, setApiBaseUrl] = useState(DEFAULT_API_BASE_URL);
  const [portalBaseUrl, setPortalBaseUrl] = useState(DEFAULT_PORTAL_BASE_URL);
  const [user, setUser] = useState<DesktopUser | null>(null);
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [devicesLoaded, setDevicesLoaded] = useState(false);
  const [recordingSignals, setRecordingSignals] = useState<
    Record<string, RecordingSourceSignal>
  >({});
  const [micDeviceId, setMicDeviceId] = useState("");
  const [outputDeviceId, setOutputDeviceId] = useState("");
  const [recording, setRecording] = useState<RecordingStatus>({
    isRecording: false,
  });
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState("");
  const [job, setJob] = useState<UploadJob | null>(null);
  const [retainedRecordings, setRetainedRecordings] = useState<
    RetainedRecording[]
  >([]);
  const [retainedAction, setRetainedAction] =
    useState<RetainedRecordingAction | null>(null);
  const [completeMissingLinkStartedAt, setCompleteMissingLinkStartedAt] =
    useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  // A ref rather than state: the guard has to be true for the next caller
  // synchronously, and a state update would not land until the next render.
  const stoppingRef = useRef(false);
  const [showSettings, setShowSettings] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const settingsDisabled = busy || recording.isRecording;
  const inputDevices = devices.filter((device) => device.direction === "input");
  const outputDevices = devices.filter(
    (device) => device.direction === "output",
  );
  const meetingUrl = job ? openMeetingUrl(portalBaseUrl, job) : undefined;
  const completeMissingLinkTimedOut = Boolean(
    job?.status === "complete" &&
    !meetingUrl &&
    completeMissingLinkStartedAt !== null &&
    Date.now() - completeMissingLinkStartedAt >=
      COMPLETE_WITHOUT_LINK_POLL_TIMEOUT_MS,
  );
  const sourceSignals = [
    buildSourceSignal(
      { id: "mic", label: "Mic" },
      getDeviceLabel(
        inputDevices,
        micDeviceId,
        "Default communications microphone",
      ),
      devicesLoaded,
      inputDevices.length > 0,
      recording.isRecording,
      recordingSignals.owner_mic,
    ),
    buildSourceSignal(
      { id: "system", label: "System/Other" },
      getDeviceLabel(
        outputDevices,
        outputDeviceId,
        "Default communications output",
      ),
      devicesLoaded,
      outputDevices.length > 0,
      recording.isRecording,
      recordingSignals.system_output,
    ),
  ];

  useEffect(() => {
    const preventBrowserContextMenu = (event: Event) => {
      event.preventDefault();
    };
    document.addEventListener("contextmenu", preventBrowserContextMenu);
    return () => {
      document.removeEventListener("contextmenu", preventBrowserContextMenu);
    };
  }, []);

  useEffect(() => {
    void invoke<DesktopUser | null>("get_session", { apiBaseUrl })
      .then(setUser)
      .catch(() => undefined);
    void invoke<RecordingStatus>("get_recording_status")
      .then(setRecording)
      .catch(() => undefined);
  }, [apiBaseUrl]);

  useEffect(() => {
    let cancelled = false;
    void invoke<RetainedRecording[]>("list_retained_recordings")
      .then((recordings) => {
        if (!cancelled) setRetainedRecordings(recordings);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    void invoke<AudioDevice[]>("list_audio_devices")
      .then((nextDevices) => {
        setDevices(nextDevices);
        setDevicesLoaded(true);
      })
      .catch((err: unknown) => {
        setDevicesLoaded(true);
        setError(formatError(err, "Failed to load devices."));
      });
  }, []);

  useEffect(() => {
    if (job?.status !== "complete" || meetingUrl) {
      setCompleteMissingLinkStartedAt(null);
      return;
    }
    setCompleteMissingLinkStartedAt((current) => current ?? Date.now());
  }, [job?.status, job?.uploadId, meetingUrl]);

  useEffect(() => {
    if (
      !job ||
      job.status === "failed" ||
      job.status === "paused" ||
      (job.status === "complete" && (meetingUrl || completeMissingLinkTimedOut))
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void invoke<{ job: UploadJob }>("get_upload_status", {
        apiBaseUrl,
        uploadId: job.uploadId,
      })
        .then((result) => {
          setJob(result.job);
          if (result.job.status === "paused") setMessage(null);
        })
        .catch(() => undefined);
    }, UPLOAD_STATUS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [apiBaseUrl, completeMissingLinkTimedOut, job, meetingUrl]);

  useEffect(() => {
    if (!recording.isRecording) {
      setRecordingSignals({});
      return;
    }

    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void window.__TAURI__?.event
      ?.listen<RecordingSourceSignal>(RECORDING_SIGNAL_EVENT, (event) => {
        if (cancelled) return;
        setRecordingSignals((current) => ({
          ...current,
          [event.payload.sourceId]: event.payload,
        }));
      })
      .then((nextUnlisten) => {
        if (cancelled) {
          nextUnlisten();
          return;
        }
        unlisten = nextUnlisten;
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      setRecordingSignals({});
      unlisten?.();
    };
  }, [recording.isRecording]);

  // The recorder announces the per-source limit rather than tearing itself
  // down, so the same stop-and-upload path runs whether the limit or the user
  // ended the recording. Held in a ref because the listener outlives the render
  // that registered it, and a stale closure would submit the title and tags as
  // they were when recording started.
  const stopAndUploadRef = useRef<(() => Promise<void>) | undefined>(undefined);
  stopAndUploadRef.current = stopAndUpload;

  useEffect(() => {
    if (!recording.isRecording) return;

    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void window.__TAURI__?.event
      ?.listen<RecordingLimitReached>(RECORDING_LIMIT_EVENT, (event) => {
        if (cancelled) return;
        setMessage(
          `Reached the ${formatLimitHours(event.payload.limitMillis)} recording limit. Uploading what was captured...`,
        );
        void stopAndUploadRef.current?.();
      })
      .then((nextUnlisten) => {
        if (cancelled) {
          nextUnlisten();
          return;
        }
        unlisten = nextUnlisten;
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [recording.isRecording]);

  async function login() {
    setBusy(true);
    setError(null);
    setMessage("Opening browser sign-in...");
    try {
      const result = await invoke<LoginResult>("login", { apiBaseUrl });
      setUser(result.user);
      setMessage(
        result.sessionPersisted
          ? "Signed in to Chronote."
          : `Signed in for this session, but Chronote could not save your session: ${
              result.persistenceWarning ?? "credential storage failed"
            }`,
      );
    } catch (err) {
      setError(formatError(err, "Sign-in failed."));
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    setBusy(true);
    setError(null);
    try {
      await invoke("logout", { apiBaseUrl });
      setUser(null);
      setMessage("Signed out.");
    } catch (err) {
      setError(formatError(err, "Sign-out failed."));
    } finally {
      setBusy(false);
    }
  }

  async function startRecording() {
    setBusy(true);
    setError(null);
    setMessage(null);
    setJob(null);
    try {
      const status = await invoke<RecordingStatus>("start_recording", {
        apiBaseUrl,
        title: title.trim() || null,
        tags: parseTags(tags),
        micDeviceId: micDeviceId || null,
        outputDeviceId: outputDeviceId || null,
      });
      setRecording(status);
      setMessage("Recording started.");
    } catch (err) {
      setError(formatError(err, "Recording failed to start."));
    } finally {
      setBusy(false);
    }
  }

  async function refreshRetainedRecordings() {
    try {
      setRetainedRecordings(
        await invoke<RetainedRecording[]>("list_retained_recordings"),
      );
    } catch {
      // Retained recordings are a recovery affordance; keep the main recorder usable.
    }
  }

  async function stopAndUpload() {
    // The limit event and the Stop button reach the same teardown, and only one
    // of them can win: the backend hands out the active recording once, so the
    // loser would report "No recording is in progress" as an upload failure and
    // clear busy while the real upload was still running.
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    setBusy(true);
    setError(null);
    setMessage("Stopping and uploading recording...");
    try {
      const result = await invoke<UploadResult>("stop_and_upload_recording", {
        apiBaseUrl,
        title: title.trim() || null,
        tags: parseTags(tags),
      });
      setJob(result.job);
      setRecording({ isRecording: false });
      setMessage(result.job.status === "paused" ? null : "Upload received.");
    } catch (err) {
      setError(
        formatError(
          err,
          "Upload failed. Your recording was saved locally for retry.",
        ),
      );
    } finally {
      await invoke<RecordingStatus>("get_recording_status")
        .then(setRecording)
        .catch(() => undefined);
      await refreshRetainedRecordings();
      setBusy(false);
      stoppingRef.current = false;
    }
  }

  async function retryRetainedRecording(recordingId: string) {
    setBusy(true);
    setRetainedAction({ recordingId, action: "retry" });
    setError(null);
    setMessage("Retrying saved recording upload...");
    try {
      const result = await invoke<UploadResult>("retry_retained_recording", {
        apiBaseUrl,
        recordingId,
      });
      setJob(result.job);
      setMessage(result.job.status === "paused" ? null : "Upload received.");
      await refreshRetainedRecordings();
    } catch (err) {
      setError(
        formatError(
          err,
          "Retry failed. Your recording is still saved locally.",
        ),
      );
      await refreshRetainedRecordings();
    } finally {
      setRetainedAction(null);
      setBusy(false);
    }
  }

  async function openRetainedRecording(recordingId: string) {
    setRetainedAction({ recordingId, action: "open" });
    setError(null);
    try {
      await invoke("open_retained_recording", { recordingId });
    } catch (err) {
      setError(formatError(err, "Failed to open saved recording folder."));
    } finally {
      setRetainedAction(null);
    }
  }

  async function deleteRetainedRecording(recordingId: string) {
    if (!window.confirm("Delete this saved recording from this computer?")) {
      return;
    }
    setRetainedAction({ recordingId, action: "delete" });
    setError(null);
    try {
      await invoke("delete_retained_recording", { recordingId });
      await refreshRetainedRecordings();
      setMessage("Saved recording deleted.");
    } catch (err) {
      setError(formatError(err, "Failed to delete saved recording."));
    } finally {
      setRetainedAction(null);
    }
  }

  async function openExternalUrl(
    event: MouseEvent<HTMLAnchorElement>,
    url: string,
  ) {
    event.preventDefault();
    setError(null);
    try {
      await invoke("open_external_url", { url });
    } catch (err) {
      setError(formatError(err, "Failed to open Chronote."));
    }
  }

  function runWindowCommand(command: string) {
    void invoke(command).catch((err: unknown) => {
      setError(formatError(err, "Window action failed."));
    });
  }

  return (
    <main className="app-shell">
      <DesktopTitleBar
        user={user}
        busy={busy}
        isRecording={recording.isRecording}
        showSettings={showSettings}
        onToggleSettings={() => setShowSettings((value) => !value)}
        logout={logout}
        runWindowCommand={runWindowCommand}
      />
      <DesktopUpdates
        recordingBusy={busy}
        isRecording={recording.isRecording}
        showSettings={showSettings}
      />

      {!user ? (
        <section className="panel auth-panel">
          <h1>Sign in to record</h1>
          <p>
            Chronote Desktop records your microphone and computer audio, then
            uploads the result as a personal meeting.
          </p>
          <button type="button" onClick={login} disabled={busy}>
            Sign in with Chronote
          </button>
          {message ? <p className="message">{message}</p> : null}
          {error ? <p className="error">{error}</p> : null}
        </section>
      ) : (
        <>
          <section className="record-layout">
            <RecorderPanel
              busy={busy}
              error={error}
              isRecording={recording.isRecording}
              message={message}
              sourceSignals={sourceSignals}
              startedAt={recording.startedAt}
              tags={tags}
              title={title}
              onStartRecording={startRecording}
              onStopAndUpload={stopAndUpload}
              onTagsChange={setTags}
              onTitleChange={setTitle}
            />

            <aside className="panel side-panel">
              <h2>Recent</h2>
              <RecentUpload
                job={job}
                meetingUrl={meetingUrl}
                portalBaseUrl={portalBaseUrl}
                completeMissingLinkTimedOut={completeMissingLinkTimedOut}
                openExternalUrl={openExternalUrl}
              />
              {retainedRecordings.length > 0 ? (
                <div className="retained-recordings">
                  <h3>Saved recordings</h3>
                  <p>
                    Saved recordings stay on this computer until uploaded or
                    deleted. Paused drafts cannot be retried.
                  </p>
                  {retainedRecordings.map((retained) => {
                    const runningAction =
                      retainedAction?.recordingId === retained.recordingId
                        ? retainedAction.action
                        : null;
                    return (
                      <RetainedRecordingCard
                        key={retained.recordingId}
                        retained={retained}
                        runningAction={runningAction}
                        busy={busy}
                        isRecording={recording.isRecording}
                        onRetry={retryRetainedRecording}
                        onOpen={openRetainedRecording}
                        onDelete={deleteRetainedRecording}
                      />
                    );
                  })}
                </div>
              ) : null}
            </aside>
          </section>
        </>
      )}

      {showSettings ? (
        <section className="panel settings-panel">
          <h2>Audio Sources</h2>
          <div className="settings-grid">
            <label>
              Microphone
              <select
                value={micDeviceId}
                onChange={(event) => setMicDeviceId(event.currentTarget.value)}
                disabled={settingsDisabled}
              >
                <option value="">Default communications microphone</option>
                {inputDevices.map((device) => (
                  <option key={device.id} value={device.id}>
                    {device.name}
                    {device.isDefaultCommunications ? " (default)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              System output
              <select
                value={outputDeviceId}
                onChange={(event) =>
                  setOutputDeviceId(event.currentTarget.value)
                }
                disabled={settingsDisabled}
              >
                <option value="">Default communications output</option>
                {outputDevices.map((device) => (
                  <option key={device.id} value={device.id}>
                    {device.name}
                    {device.isDefaultCommunications ? " (default)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              API base URL
              <input
                value={apiBaseUrl}
                onChange={(event) => setApiBaseUrl(event.currentTarget.value)}
                disabled={settingsDisabled}
              />
            </label>
            <label>
              Portal base URL
              <input
                value={portalBaseUrl}
                onChange={(event) =>
                  setPortalBaseUrl(event.currentTarget.value)
                }
                disabled={busy}
              />
            </label>
          </div>
        </section>
      ) : null}
    </main>
  );
}
