import { useState } from "react";
import { Dialog } from "./StudioParts";
import "./RetainedRecordingCard.css";

type RetainedRecordingSource = {
  sourceId: string;
  kind: string;
  label: string;
  fileSize: number;
  segmentCount: number;
  uploadedSegmentCount: number;
};

export type RetainedRecording = {
  recordingId: string;
  confirmDestination: boolean;
  startedAt: string;
  stoppedAt: string;
  retainedAt: string;
  title?: string | null;
  tags: string[];
  status: string;
  errorMessage?: string | null;
  localPath: string;
  sources: RetainedRecordingSource[];
};

export type RetainedRecordingAction = {
  recordingId: string;
  action: "retry" | "open" | "delete";
};

function RecordingIdentity({ retained }: Pick<CardProps, "retained">) {
  const started = !Number.isNaN(Date.parse(retained.startedAt));
  const stamp = started ? retained.startedAt : retained.retainedAt;
  const date = new Date(stamp);
  return (
    <>
      <strong title={retained.title || undefined}>
        {retained.title || "Untitled recording"}
      </strong>
      <span>
        {Number.isNaN(date.getTime()) ? (
          "Start time unavailable"
        ) : (
          <>
            {started ? "Started" : "Saved"}{" "}
            <time dateTime={stamp}>{date.toLocaleString()}</time>
          </>
        )}
      </span>
    </>
  );
}

function formatBytes(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function uploadProgress(sources: RetainedRecordingSource[]) {
  const total = sources.reduce((n, source) => n + source.segmentCount, 0);
  const confirmed = sources.reduce(
    (n, source) => n + source.uploadedSegmentCount,
    0,
  );
  if (!total)
    return "No finished audio files found. Check the recording folder.";
  if (confirmed === total)
    return "Audio uploaded. Retry to confirm the meeting.";
  if (!confirmed) return "Audio saved on this computer. Retry when connected.";
  return `${confirmed} of ${total} audio segments confirmed. Retry sends only missing audio.`;
}

type CardProps = {
  retained: RetainedRecording;
  runningAction: RetainedRecordingAction["action"] | null;
  busy: boolean;
  isRecording: boolean;
  destination: { name: string; service: string };
  onRetry: (recordingId: string, confirmDestination: boolean) => void;
  onOpen: (recordingId: string) => void;
  onDelete: (recordingId: string) => void;
};

function DeleteCopy({
  retained,
  runningAction,
  onDelete,
  disabled,
}: Pick<CardProps, "retained" | "runningAction" | "onDelete"> & {
  disabled: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const close = () => setConfirm(false);
  function remove() {
    if (disabled) return;
    close();
    onDelete(retained.recordingId);
  }
  return (
    <>
      <button
        type="button"
        className="secondary-button delete-local"
        onClick={() => setConfirm(true)}
        disabled={disabled}
      >
        {runningAction === "delete" ? "Deleting…" : "Delete"}
      </button>
      {confirm ? (
        <Dialog title="Delete local recording?" close={close}>
          <div className="recording-confirm">
            <RecordingIdentity retained={retained} />
            <p>
              {retained.status === "uploaded_cleanup_failed"
                ? "Chronote received this upload. Deleting the local files keeps the meeting in Chronote."
                : "Desktop hasn’t confirmed the upload. These files may be your only copy."}
            </p>
            <p>
              Deleting this recording folder permanently removes all its files.
            </p>
            <div className="row wrap">
              <button className="secondary-button" onClick={close}>
                Keep files
              </button>
              <button
                className="delete-confirm push"
                disabled={disabled}
                onClick={remove}
              >
                Delete local files
              </button>
            </div>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}

function RetryUpload({
  retained,
  destination,
  runningAction,
  onRetry,
  disabled,
}: Pick<CardProps, "retained" | "destination" | "runningAction" | "onRetry"> & {
  disabled: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const close = () => setConfirm(false);
  function retry() {
    if (disabled) return;
    if (retained.confirmDestination && !confirm) {
      setConfirm(true);
      return;
    }
    close();
    onRetry(retained.recordingId, confirm);
  }
  return (
    <>
      <button
        type="button"
        className="retry-upload"
        onClick={retry}
        disabled={disabled}
      >
        {runningAction === "retry" ? "Retrying…" : "Retry upload"}
      </button>
      {confirm ? (
        <Dialog title="Confirm upload account" close={close}>
          <div className="recording-confirm">
            <RecordingIdentity retained={retained} />
            <p>This older recording doesn’t say which account saved it.</p>
            <p>
              Upload to <strong>{destination.name}</strong> on{" "}
              <strong>{destination.service}</strong>?
            </p>
            <div className="row wrap">
              <button className="secondary-button" onClick={close}>
                Cancel
              </button>
              <button className="push" disabled={disabled} onClick={retry}>
                Upload here
              </button>
            </div>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}

function RecordingActions(props: CardProps) {
  const { retained, runningAction, onOpen, busy, isRecording } = props;
  const filesOnly = retained.status === "files_only";
  const retryable =
    retained.status === "failed_upload" &&
    retained.sources.some((source) => source.segmentCount > 0);
  const locked = busy || isRecording || runningAction !== null;
  return (
    <div className="retained-actions">
      {filesOnly || retained.status === "uploaded_cleanup_failed" ? null : (
        <RetryUpload {...props} disabled={locked || !retryable} />
      )}
      <button
        type="button"
        className={filesOnly ? "open-files" : "secondary-button"}
        onClick={() => onOpen(retained.recordingId)}
        disabled={runningAction !== null}
      >
        {runningAction === "open" ? "Opening…" : "Open folder"}
      </button>
      {filesOnly ? null : <DeleteCopy {...props} disabled={locked} />}
    </div>
  );
}

function Description({ retained }: Pick<CardProps, "retained">) {
  if (retained.status === "files_only")
    return (
      <>
        <strong>Check recording folder</strong>
        <span>
          Folder {retained.recordingId.slice(0, 8)}
          {Number.isNaN(Date.parse(retained.retainedAt))
            ? null
            : " · Updated " + new Date(retained.retainedAt).toLocaleString()}
        </span>
        <p className="remaining">
          Desktop couldn’t read the recording details. Open the folder and copy
          any audio you want to keep.
        </p>
      </>
    );
  return (
    <>
      <RecordingIdentity retained={retained} />
      {retained.status === "paused" ? (
        <p className="message">
          {retained.errorMessage ??
            "This draft is preserved and paused. Recovery is not available yet."}
        </p>
      ) : retained.errorMessage ? (
        <p className="message">{retained.errorMessage}</p>
      ) : null}
      {retained.status === "failed_upload" ? (
        <p className="remaining">{uploadProgress(retained.sources)}</p>
      ) : null}
    </>
  );
}

export function RetainedRecordingCard(props: CardProps) {
  const { retained } = props;
  return (
    <article className="retained-recording-card">
      <Description retained={retained} />
      <RecordingActions {...props} />
      <details>
        <summary>
          {retained.status === "files_only"
            ? "Folder location"
            : "Recording files"}
        </summary>
        {retained.sources.length ? (
          <p>
            {retained.sources
              .map(
                (source) =>
                  `${source.label}: ${source.uploadedSegmentCount} of ${source.segmentCount} confirmed, ${formatBytes(source.fileSize)}`,
              )
              .join(" | ")}
          </p>
        ) : null}
        <code>{retained.localPath}</code>
      </details>
    </article>
  );
}
