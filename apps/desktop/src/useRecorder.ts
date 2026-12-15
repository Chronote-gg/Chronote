import { useEffect, useEffectEvent, useRef, useState } from "react";
import { formatError, invoke } from "./desktopBridge";
import { useNativeEvent } from "./useNativeEvent";
import { useAudio } from "./useAudio";
import { useMediaFile, type FileSummary } from "./useMediaFile";
import { tagsFrom, fieldError } from "./MeetingFields";
import type { DetailsEdit } from "./RecordingDetails";
import { useUpload, type UploadJob, type UploadResult } from "./useUpload";
import type {
  RetainedRecording,
  RetainedRecordingAction,
} from "./RetainedRecordingCard";

type RecordingStatus = DetailsEdit & {
  isRecording: boolean;
  isUploading?: boolean;
  lastUpload?: UploadJob | null;
  mediaFile?: FileSummary | null;
  startedAt?: string;
  micDeviceId?: string | null;
  outputDeviceId?: string | null;
};
export type RecordingProgress = {
  startedAt: string;
  sealed: number;
  uploaded: number;
  failed: number;
};
type Limit = { limitMillis: number };
type Work =
  | "starting"
  | "stopping"
  | "uploading"
  | "retrying"
  | "restoring"
  | "choosing"
  | "importing"
  | null;
const idle: RecordingStatus = { isRecording: false };

function transferPhase(work: Work) {
  if (work === "stopping" || work === "uploading" || work === "restoring")
    return work;
}

const readStatus = () => readNative<RecordingStatus>("get_recording_status");

async function readNative<T>(
  command: "get_recording_status" | "list_retained_recordings",
  args?: Record<string, unknown>,
) {
  let timer: number | undefined;
  try {
    return await Promise.race([
      invoke<T>(command, args),
      new Promise<null>((resolve) => {
        timer = window.setTimeout(() => resolve(null), 10000);
      }),
    ]);
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

type Inventory = { recordings: RetainedRecording[]; otherAccount: boolean };
function useSaved(ready: boolean, apiBaseUrl: string, userId: string) {
  const [otherAccount, setOtherAccount] = useState(false);
  const [items, setItems] = useState<RetainedRecording[]>([]);
  const [action, setAction] = useState<RetainedRecordingAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const sequence = useRef(0);
  async function refresh() {
    const request = ++sequence.current;
    setScanning(true);
    const result = await readNative<Inventory>("list_retained_recordings", {
      apiBaseUrl,
      userId,
    });
    if (request !== sequence.current) return;
    setScanning(false);
    if (!result) {
      setError(
        "Desktop couldn’t check saved recordings. Refresh to try again.",
      );
      return;
    }
    setItems(result.recordings);
    setOtherAccount(result.otherAccount);
    setError(null);
  }
  useEffect(() => {
    if (ready) void refresh();
    return () => {
      sequence.current++;
    };
  }, [ready]);
  async function perform(recordingId: string, kind: "open" | "delete") {
    if (action) return;
    const item = items.find((entry) => entry.recordingId === recordingId);
    if (
      !item ||
      (kind === "delete" && (scanning || item.status === "files_only"))
    )
      return;
    setError(null);
    setAction({ recordingId, action: kind });
    try {
      await invoke(
        kind === "open"
          ? "open_retained_recording"
          : "delete_retained_recording",
        { recordingId, apiBaseUrl, userId },
      );
      if (kind === "delete") await refresh();
    } catch (err) {
      setError(formatError(err, "Could not access the saved recording."));
    } finally {
      setAction(null);
    }
  }
  return {
    items,
    otherAccount,
    action,
    setAction,
    error,
    refresh,
    perform,
    scanning,
  };
}

function useRecordingProgress(recording: RecordingStatus) {
  const [progress, setProgress] = useState<RecordingProgress | null>(null);
  const { isRecording, startedAt } = recording;
  useEffect(() => {
    setProgress(null);
    if (!isRecording) return;
    let active = true;
    let timer: number;
    async function update() {
      try {
        const next = await invoke<RecordingProgress | null>(
          "get_recording_progress",
        );
        if (active && next && next.startedAt === startedAt) setProgress(next);
      } catch {
        if (active) setProgress(null);
      }
      if (active) timer = window.setTimeout(() => void update(), 3000);
    }
    void update();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [isRecording, startedAt]);
  return progress;
}

export function useRecorder(apiBaseUrl: string, userId: string) {
  const [recording, setRecording] = useState<RecordingStatus>(idle);
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState("");
  const [work, setWork] = useState<Work>(null);
  const [readiness, setReadiness] = useState<"checking" | "ready" | "failed">(
    "checking",
  );
  const initializing = readiness !== "ready";
  const [issue, setIssue] = useState<string | null>(null);
  const [limit, setLimit] = useState<string | null>(null);
  const [closeBlocked, setCloseBlocked] = useState(false);
  const reserved = useRef(false);
  const active = recording.isRecording;
  const transfer = transferPhase(work);
  const capturing = active && !transfer;
  const progress = useRecordingProgress(capturing ? recording : idle);
  const audio = useAudio(capturing);
  const upload = useUpload(apiBaseUrl);
  const saved = useSaved(!initializing && Boolean(userId), apiBaseUrl, userId);
  const busy = work !== null || initializing;
  const metadata = { title: title.trim() || null, tags: tagsFrom(tags) };
  const media = useMediaFile({
    apiBaseUrl,
    userId,
    active,
    reserve,
    release,
    receive: upload.receive,
  });
  const restore = useEffectEvent(
    (status: RecordingStatus, wasUploading: boolean) => {
      setRecording(status);
      if (status.isRecording) {
        audio.setInput(status.micDeviceId ?? "");
        audio.setOutput(status.outputDeviceId ?? "");
      }
      if (status.mediaFile) media.restore(status.mediaFile);
      if (status.lastUpload) upload.receive(status.lastUpload);
      else if (wasUploading && status.mediaFile)
        setIssue("Check Upload media to finish your file upload.");
      else if (wasUploading)
        setIssue(
          "Check Saved locally to see which recordings still need to upload.",
        );
    },
  );
  useEffect(() => {
    if (readiness !== "checking") return;
    let current = true;
    let wasUploading = false;
    let timer: number;
    async function resume() {
      const status = await readStatus();
      if (!current) return;
      if (!status) {
        setWork(null);
        setReadiness("failed");
        return;
      }
      if (status.isUploading) {
        wasUploading = true;
        setWork("restoring");
        timer = window.setTimeout(() => void resume(), 750);
        return;
      }
      restore(status, wasUploading);
      if (wasUploading) {
        setWork(null);
        setCloseBlocked(false);
      }
      setReadiness("ready");
    }
    void resume();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [readiness]);

  useNativeEvent<string>("recording-sources-stopped", active, (startedAt) => {
    if (startedAt === recording.startedAt)
      setWork((current) => (current === "stopping" ? "uploading" : current));
  });
  useNativeEvent("desktop-close-blocked", true, () => setCloseBlocked(true));
  useNativeEvent<Limit>(
    "recording-limit-reached",
    capturing,
    ({ limitMillis }) => {
      const hours = limitMillis / 3600000;
      setLimit(
        "Reached the " +
          hours +
          " hour recording limit. Finishing your recording…",
      );
      void stop();
    },
  );
  function reserve(next: Work) {
    if (reserved.current || initializing) return false;
    reserved.current = true;
    setIssue(null);
    setWork(next);
    return true;
  }
  function release() {
    reserved.current = false;
    setWork(null);
    setCloseBlocked(false);
  }
  async function start() {
    if (active || fieldError(title, tags) || !reserve("starting")) return;
    setLimit(null);
    try {
      const status = await invoke<RecordingStatus>("start_recording", {
        apiBaseUrl,
        userId,
        ...metadata,
        micDeviceId: audio.input || null,
        outputDeviceId: audio.output || null,
      });
      setRecording(status);
      upload.receive(null);
    } catch (err) {
      setIssue(
        formatError(
          err,
          "Could not start recording. Check both audio sources.",
        ),
      );
      await saved.refresh();
    } finally {
      release();
    }
  }

  async function stop() {
    if (!active || !reserve("stopping")) return;
    setCloseBlocked(false);
    try {
      const result = await invoke<UploadResult>("stop_and_upload_recording", {
        apiBaseUrl,
      });
      upload.receive(result.job);
      setRecording(idle);
      setTitle("");
      setTags("");
    } catch (err) {
      setIssue(
        formatError(
          err,
          "The upload did not finish. Check saved recordings below.",
        ),
      );
      const status = await readStatus();
      setRecording(status ?? idle);
      if (!status) setReadiness("failed");
      else if (!status.isRecording) {
        setTitle("");
        setTags("");
      }
    } finally {
      setLimit(null);
      await saved.refresh();
      release();
    }
  }

  async function retry(recordingId: string, confirmDestination = false) {
    const item = saved.items.find((entry) => entry.recordingId === recordingId);
    if (
      active ||
      saved.action ||
      saved.scanning ||
      item?.status !== "failed_upload" ||
      (item.confirmDestination && !confirmDestination) ||
      !reserve("retrying")
    )
      return;
    saved.setAction({ recordingId, action: "retry" });
    try {
      const result = await invoke<UploadResult>("retry_retained_recording", {
        apiBaseUrl,
        recordingId,
        userId,
        confirmDestination,
      });
      upload.receive(result.job);
    } catch (err) {
      setIssue(
        formatError(
          err,
          "Retry failed. Your recording is still saved locally.",
        ),
      );
    } finally {
      await saved.refresh();
      saved.setAction(null);
      release();
    }
  }

  function changeDetails(edit: DetailsEdit) {
    setRecording((current) =>
      current.isRecording && current.startedAt === recording.startedAt
        ? { ...current, ...edit }
        : current,
    );
  }

  function close() {
    if (active || work) {
      setCloseBlocked(true);
      return;
    }
    void invoke("close_window").catch((err) =>
      setIssue(formatError(err, "Could not close the window.")),
    );
  }
  return {
    active,
    busy,
    initializing,
    statusUnavailable: readiness === "failed",
    checkRecorder: () => setReadiness("checking"),
    capturing,
    transfer,
    work,
    recording,
    progress,
    audio,
    upload,
    media,
    saved,
    issue,
    setIssue,
    limit,
    closeBlocked,
    setCloseBlocked,
    close,
    start,
    stop,
    retry,
    changeDetails,
    title: active ? (recording.details?.title ?? "") : title,
    setTitle,
    tags,
    setTags,
  };
}
export type Recorder = ReturnType<typeof useRecorder>;
