import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

import {
  MeetingFields,
  fieldError,
  type MeetingFieldsProps,
} from "./MeetingFields";

export type SourceSignalStatus =
  "checking" | "ready" | "recording" | "silent" | "unavailable";

export type SourceSignal = {
  id: string;
  label: string;
  detail: string;
  status: SourceSignalStatus;
  level: number | null;
};

const startPrompts = {
  ready: { label: "Record", detail: "Your notes will appear in My meetings." },
  checking: {
    label: "Checking…",
    detail: "Looking for a recording or upload in progress.",
  },
  starting: {
    label: "Starting…",
    detail: "Connecting to your microphone and system audio.",
  },
};

export type RecorderPanelProps = MeetingFieldsProps & {
  startState?: keyof typeof startPrompts;
  busy: boolean;
  error: string | null;
  isRecording: boolean;
  message: string | null;
  sourceSignals: SourceSignal[];
  sourcePickers?: ReactNode;
  startedAt?: string;
  variant?: "default" | "compact";
  onStartRecording: () => void;
  onStopAndUpload: () => void;
};

const clampLevel = (level: number | null) => {
  if (level === null || Number.isNaN(level)) return null;
  return Math.min(1, Math.max(0, level));
};

const statusHints: Partial<Record<SourceSignalStatus, string>> = {
  checking: "Checking signal...",
  silent: "No signal detected",
  unavailable: "Source unavailable",
};

export function SourceSignalCard({ source }: { source: SourceSignal }) {
  const level = clampLevel(source.level);
  const levelPercent = level === null ? 0 : Math.round(level * 100);
  const statusHint = statusHints[source.status];
  const meterStyle = {
    "--source-signal-level": `${levelPercent}%`,
  } as CSSProperties;

  return (
    <article className="source-card" data-source={source.id}>
      <div className="source-card-header">
        <div>
          <strong>{source.label}</strong>
          <span className="source-detail" title={source.detail}>
            {source.detail}
          </span>
        </div>
      </div>
      <div
        aria-label={`${source.label} signal level${statusHint ? `: ${statusHint}` : ""}`}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={levelPercent}
        aria-valuetext={
          level === null ? (statusHint ?? "No reading") : undefined
        }
        data-status={source.status}
        className="source-meter"
        role="meter"
        style={meterStyle}
      >
        <span />
      </div>
      {statusHint ? (
        <span className="source-status-hint">{statusHint}</span>
      ) : null}
    </article>
  );
}

export function RecordingTimer({ startedAt }: { startedAt: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return null;
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  const time = [
    Math.floor(seconds / 3600),
    Math.floor(seconds / 60) % 60,
    seconds % 60,
  ]
    .map((unit) => String(unit).padStart(2, "0"))
    .join(":");
  return (
    <span role="timer" aria-label="Elapsed recording time">
      {time}
    </span>
  );
}

export function RecorderPanel({
  busy,
  error,
  isRecording,
  message,
  sourceSignals,
  sourcePickers,
  startState = "ready",
  startedAt,
  tags,
  title,
  variant = "default",
  onStartRecording,
  onStopAndUpload,
  onTagsChange,
  onTitleChange,
}: RecorderPanelProps) {
  const prompt = startPrompts[startState];
  return (
    <div className={`panel recorder-panel recorder-panel-${variant}`}>
      <div className="location">
        My meetings <span>/</span> Personal
      </div>
      <h1>Recorder</h1>
      <div className="record-action-row">
        <div className="record-meta">
          <strong>
            {isRecording ? "Recording in progress" : "Personal recording"}
          </strong>
          {isRecording && startedAt ? (
            <RecordingTimer key={startedAt} startedAt={startedAt} />
          ) : null}
          {!isRecording ? <span role="status">{prompt.detail}</span> : null}
        </div>
        {!isRecording ? (
          <button
            type="button"
            className="record-button"
            onClick={onStartRecording}
            disabled={
              busy || startState !== "ready" || Boolean(fieldError(title, tags))
            }
          >
            {prompt.label}
          </button>
        ) : (
          <button
            type="button"
            className="record-button recording"
            onClick={onStopAndUpload}
            disabled={busy}
          >
            Stop and upload
          </button>
        )}
      </div>
      {sourcePickers ?? (
        <div className="source-grid" aria-label="Audio source status">
          {sourceSignals.map((source) => (
            <SourceSignalCard key={source.id} source={source} />
          ))}
        </div>
      )}
      <MeetingFields
        title={title}
        tags={tags}
        onTitleChange={onTitleChange}
        onTagsChange={onTagsChange}
        disabled={busy || isRecording}
      />
      {message ? <p className="message">{message}</p> : null}
      {error ? <p className="error">{error}</p> : null}
    </div>
  );
}
