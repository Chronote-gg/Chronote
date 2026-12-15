import {
  IconCloudCheck,
  IconDeviceFloppy,
  IconHeadphones,
  IconMicrophone,
} from "@tabler/icons-react";
import { useId, type ReactNode } from "react";
import type { Recorder } from "./useRecorder";
import type { SourceSignal, SourceSignalStatus } from "./RecorderPanel";
import type { AudioSettings } from "./useAudio";

type History = AudioSettings["history"];
const statusLabel: Record<SourceSignalStatus, string> = {
  ready: "Ready",
  checking: "Checking",
  silent: "Quiet",
  recording: "Receiving audio",
  unavailable: "No audio signal",
};

function PeakHistory({
  history,
  source,
}: {
  history: History;
  source: SourceSignal;
}) {
  const last = history.at(-1)?.tick ?? 0;
  const path = history
    .map((frame) => {
      const peak = source.id === "mic" ? frame.mic : frame.system;
      if (peak <= 0) return "";
      const size = Math.max(1, Math.sqrt(peak) * 22);
      const x = 398 - (last - frame.tick) * 4;
      return (
        "M" + x + " " + (24 - size).toFixed(1) + "v" + (2 * size).toFixed(1)
      );
    })
    .join("");
  return (
    <svg
      viewBox="0 0 400 48"
      preserveAspectRatio="none"
      className="peaks"
      aria-hidden
    >
      <path d="M2 24h398" strokeDasharray="0.1 3.9" opacity=".32" />
      <path d={path} />
    </svg>
  );
}

function InputActivity({
  history,
  source,
}: {
  history: History;
  source: SourceSignal;
}) {
  return (
    <div className="audio-track" data-source={source.id}>
      <div className="row">
        {source.id === "mic" ? <IconMicrophone /> : <IconHeadphones />}
        <strong>{source.label}</strong>
        <span title={source.detail} className="device">
          {source.detail}
        </span>
        <small className="push" data-state={source.status}>
          {statusLabel[source.status]}
        </small>
      </div>
      <PeakHistory history={history} source={source} />
    </div>
  );
}

export function InputMonitor({
  recorder,
  live,
  notice,
}: {
  recorder: Recorder;
  live: boolean;
  notice?: ReactNode;
}) {
  const heading = useId();
  const { progress, audio } = recorder;
  return (
    <section className="monitor scroll" aria-labelledby={heading} tabIndex={0}>
      <div className="monitor-body">
        {notice}
        <div className="row">
          <h2 id={heading}>Audio activity</h2>
          <small className="push">Last 20 seconds</small>
        </div>
        {audio.signals.map((source) => (
          <InputActivity
            key={source.id}
            source={source}
            history={audio.history}
          />
        ))}
        {progress?.sealed ? (
          <div className="progress-row">
            <span>
              <IconDeviceFloppy />
              {progress.sealed} {progress.sealed === 1 ? "segment" : "segments"}{" "}
              saved locally
            </span>
            <span>
              <IconCloudCheck />
              {progress.uploaded} confirmed
            </span>
          </div>
        ) : null}
        {progress?.failed ? (
          <p className="warn">
            Your audio is saved on this computer. Chronote will retry when you
            stop.
          </p>
        ) : null}
        <p>
          {live
            ? "Your final transcript and notes will be prepared after upload."
            : "Your transcript and notes will be prepared after upload."}
        </p>
      </div>
    </section>
  );
}
