import {
  IconAlertTriangle,
  IconCheck,
  IconCloudUpload,
  IconFileText,
  IconMinus,
  IconWaveSine,
  IconX,
} from "@tabler/icons-react";
import { invoke } from "./desktopBridge";
import type { Recorder } from "./useRecorder";
import type { MeetingKey } from "./library";
import type { UploadState } from "./useUpload";

type Phase = NonNullable<Recorder["transfer"]>;
const steps = {
  stopping: {
    label: "Stopping recording",
    detail:
      "Waiting for the microphone and system audio to stop. Keep Chronote open.",
  },
  uploading: {
    label: "Uploading recording",
    detail: "Recording stopped. Keep Chronote open while your audio uploads.",
  },
  restoring: {
    label: "Finishing your upload",
    detail: "Keep Chronote open while it checks the upload in progress.",
  },
};

function Progress({ phase }: { phase: Phase }) {
  if (phase === "restoring")
    return <IconCloudUpload className="transfer-symbol" />;
  const stopped = phase === "uploading";
  return (
    <ol className="transfer-steps" aria-label="Meeting progress">
      <li aria-current={!stopped ? "step" : undefined}>
        {stopped ? <IconCheck /> : <IconWaveSine />}
        {stopped ? "Stopped" : "Stopping"}
      </li>
      <li aria-current={stopped ? "step" : undefined}>
        <IconCloudUpload />
        Upload
      </li>
      <li>
        <IconFileText />
        Notes
      </li>
    </ol>
  );
}

export function TransferPage({
  phase,
  title,
  onError,
}: {
  phase: Phase;
  title: string;
  onError: (message: string) => void;
}) {
  const { label, detail } = steps[phase];
  return (
    <div className="transfer-page scroll">
      <section>
        <Progress phase={phase} />
        {title.trim() ? <small title={title}>{title}</small> : null}
        <div role="status" aria-atomic="true">
          <h1>{label}</h1>
          <p>{detail}</p>
        </div>
        <button
          className="secondary-button"
          onClick={() =>
            void invoke("minimize_window").catch(() =>
              onError("Couldn’t minimize Chronote."),
            )
          }
        >
          <IconMinus />
          Minimize Chronote
        </button>
      </section>
    </div>
  );
}

function receiptStatus({ job, offline, timedOut, processing }: UploadState) {
  if (job?.status === "complete") return "Notes ready";
  if (job?.status === "paused") return "Draft paused";
  if (job?.status === "failed") return "Processing failed";
  if (!processing || offline || timedOut) return "Check upload";
  return "Preparing notes";
}

export function TransferStrip({
  phase,
  upload,
  canRead,
  open,
  dismiss,
}: {
  phase?: Phase;
  upload: UploadState;
  canRead: boolean;
  open: (key?: MeetingKey) => void;
  dismiss: () => void;
}) {
  const complete = !phase && upload.job?.status === "complete";
  const key = complete && canRead ? upload.link : undefined;
  return (
    <footer className="transfer-strip row">
      {phase === "stopping" ? (
        <IconWaveSine />
      ) : complete ? (
        <IconCheck />
      ) : (
        <IconCloudUpload />
      )}
      <strong role="status">
        {phase ? steps[phase].label : receiptStatus(upload)}
      </strong>
      <button className="secondary-button push" onClick={() => open(key)}>
        {key ? "View notes" : "View progress"}
      </button>
      {!phase ? (
        <button
          className="icon"
          aria-label="Dismiss upload status"
          onClick={dismiss}
        >
          <IconX />
        </button>
      ) : null}
    </footer>
  );
}

export function RecorderUnavailable({ retry }: { retry: () => void }) {
  return (
    <div className="transfer-page scroll">
      <section>
        <IconAlertTriangle className="transfer-symbol warn" />
        <div role="alert">
          <h1>Couldn’t check the recorder</h1>
          <p>
            A recording or upload may still be in progress. Check again to
            reconnect.
          </p>
        </div>
        <button className="primary" onClick={retry}>
          Check recorder
        </button>
      </section>
    </div>
  );
}
