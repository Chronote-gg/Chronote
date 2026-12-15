import { useState } from "react";
import {
  IconArrowBackUp,
  IconCircleCheck,
  IconChevronDown,
  IconCloudOff,
  IconCloudUpload,
  IconFileText,
  IconRefresh,
  IconSquareFilled,
  IconWaveSine,
} from "@tabler/icons-react";
import { SourcePickers } from "./SourcePickers";
import { InputMonitor } from "./InputMonitor";
import { RecordingDetails } from "./RecordingDetails";
import {
  RecorderPanel,
  RecordingTimer,
  SourceSignalCard,
} from "./RecorderPanel";
import { SavedRecordings } from "./SavedRecordings";
import type { Session } from "./session";
import type { Recorder } from "./useRecorder";
import { meetingPath, uploadCopy } from "./useUpload";
import type { MeetingKey } from "./library";
import { PortalLink, Tabs } from "./StudioParts";
import { Transcript } from "./Transcript";
import {
  type LocalPreview,
  CaptionControl,
  CaptionNotice,
} from "./LocalCaptions";

type RecorderProps = { recorder: Recorder };

type ReadyProps = RecorderProps & {
  session: Session;
  open: (item: MeetingKey) => void;
};
function UploadActions({ recorder, session, open }: ReadyProps) {
  const { job, link, offline, check, timedOut } = recorder.upload;
  const allowed = session.user?.scopes.includes("meetings:read");
  return (
    <div className="row wrap actions">
      {link && allowed ? (
        <button className="secondary-button" onClick={() => open(link)}>
          <IconFileText />
          {job?.status === "complete" ? "View notes" : "View meeting"}
        </button>
      ) : null}
      {link ? (
        <PortalLink
          session={session}
          path={meetingPath(link.serverId, link.id)}
          className="meeting-link"
        >
          Open created meeting
        </PortalLink>
      ) : null}
      {!link && timedOut ? (
        <PortalLink session={session} path="/portal/meetings">
          Find in My meetings
        </PortalLink>
      ) : null}
      {offline || timedOut ? (
        <button className="quiet" onClick={check}>
          <IconRefresh />
          Check again
        </button>
      ) : null}
    </div>
  );
}

export function UploadNotice(props: ReadyProps) {
  const { job, link, processing, offline, timedOut } = props.recorder.upload;
  if (!job) return null;
  const ready = job.status === "complete";
  return (
    <section className="upload-notice" aria-label="Latest upload">
      <span className="upload-icon">
        {ready ? <IconCircleCheck /> : <IconCloudUpload />}
      </span>
      <div className="upload-body">
        {job.status !== "paused" && job.status !== "failed" ? (
          <small>Upload received.</small>
        ) : null}
        <strong role="status">
          {uploadCopy(job, Boolean(link), timedOut)}
        </strong>
        {job.errorMessage ? <p>{job.errorMessage}</p> : null}
        {processing && !link && !offline && !timedOut ? (
          <p>Checking processing status...</p>
        ) : null}
        {processing && Boolean(job.segmentCount) ? (
          <p>
            Processed {job.processedSegmentCount ?? 0}/{job.segmentCount}{" "}
            recording segments.
          </p>
        ) : null}
        {offline ? (
          <p role="alert">
            Status checks interrupted. Your upload has been received.
          </p>
        ) : null}
        <UploadActions {...props} />
      </div>
    </section>
  );
}
export function Ready({ recorder, session, open }: ReadyProps) {
  const { audio, work } = recorder;
  const prioritizeSaved = Boolean(
    recorder.saved.items.length &&
    (recorder.issue ||
      recorder.upload.job?.status === "paused" ||
      (!recorder.upload.job &&
        recorder.saved.items.some(
          (item) =>
            item.status === "failed_upload" || item.status === "files_only",
        ))),
  );
  const startState =
    recorder.initializing && !work
      ? "checking"
      : work === "starting"
        ? "starting"
        : "ready";
  return (
    <section className="ready-page scroll">
      <UploadNotice recorder={recorder} session={session} open={open} />
      {prioritizeSaved ? (
        <div className="recovery-first">
          <SavedRecordings recorder={recorder} session={session} />
        </div>
      ) : null}
      <RecorderPanel
        busy={recorder.busy}
        isRecording={false}
        sourceSignals={audio.signals}
        sourcePickers={<SourcePickers audio={audio} locked={recorder.busy} />}
        title={recorder.title}
        tags={recorder.tags}
        startState={startState}
        message={
          work === "retrying" ? "Retrying saved recording upload…" : null
        }
        error={audio.error}
        onTagsChange={recorder.setTags}
        onTitleChange={recorder.setTitle}
        onStartRecording={recorder.start}
        onStopAndUpload={recorder.stop}
      />
      {!prioritizeSaved ? (
        <SavedRecordings recorder={recorder} session={session} />
      ) : null}
    </section>
  );
}

export function RecordingStudio({
  recorder,
  captions,
}: {
  recorder: Recorder;
  captions: LocalPreview;
}) {
  type Tab = "Live transcript" | "Recording" | "Audio";
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState<Tab>();
  const live = captions.enabled;
  const notice = <CaptionNotice preview={captions} />;
  const options: Tab[] = live ? ["Live transcript", "Audio"] : ["Recording"];
  function select(next?: Tab) {
    setTab(next);
    setEditing(false);
  }
  const active = tab && options.includes(tab) ? tab : options[0];
  return (
    <section className="meeting-view live-view">
      <div className="meeting-header">
        <div className="row location">
          <span>
            My meetings <span>/</span> Personal
          </span>
          <strong className="on-air push">Recording</strong>
        </div>
        <h1>{recorder.title.trim() || "Personal recording"}</h1>
        <Tabs options={options} value={active} select={select}>
          <button
            className="details-toggle"
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            Details <IconChevronDown aria-hidden="true" />
          </button>
          <CaptionControl preview={captions} resetTab={() => select()} />
        </Tabs>
      </div>
      {editing ? <RecordingDetails recorder={recorder} /> : null}
      {active === "Recording" || active === "Audio" ? (
        <InputMonitor recorder={recorder} live={live} notice={notice} />
      ) : null}
      {active === "Live transcript" ? (
        <Transcript
          turns={captions.events}
          live
          notice={notice}
          empty={
            <div className="blank">
              <IconWaveSine />
              <h2>
                {captions.status === "starting"
                  ? "Starting captions…"
                  : "Listening for speech"}
              </h2>
              <p>English (US) on this PC. Words appear after a short pause.</p>
            </div>
          }
        />
      ) : null}
    </section>
  );
}

function SegmentStatus({ progress }: Pick<Recorder, "progress">) {
  if (!progress?.sealed) return "Recording started.";
  return (
    <span
      title={`Upload confirmed for ${progress.uploaded} of ${progress.sealed} audio segments`}
    >
      {progress.uploaded}/{progress.sealed} uploaded
    </span>
  );
}

export function RecordingDock({
  recorder,
  away,
  returnToRecording,
  stop,
}: RecorderProps & {
  away: boolean;
  returnToRecording: () => void;
  stop: () => void;
}) {
  const startedAt = recorder.recording.startedAt;
  const delay = recorder.progress?.failed
    ? "Upload delayed. Audio is saved on this computer. Chronote will retry when you stop."
    : undefined;
  return (
    <footer className="recording-dock">
      <div className="clock-stack">
        <div className="row">
          <i className="dot" />
          {startedAt ? (
            <RecordingTimer key={startedAt} startedAt={startedAt} />
          ) : (
            <span>Recording</span>
          )}
        </div>
        {away ? (
          <button
            className="back-to-recording"
            onClick={returnToRecording}
            title={delay}
            aria-description={delay}
          >
            {delay ? <IconCloudOff aria-hidden="true" /> : <IconArrowBackUp />}
            Back to recording
          </button>
        ) : (
          <small className="recording-label" title={delay}>
            {delay ? (
              <span role="status">Upload delayed</span>
            ) : (
              <SegmentStatus progress={recorder.progress} />
            )}
          </small>
        )}
      </div>
      <div className="source-grid" aria-label="Audio source status">
        {recorder.audio.signals.map((source) => (
          <SourceSignalCard key={source.id} source={source} />
        ))}
      </div>
      <button
        className="record-button recording"
        disabled={recorder.busy}
        onClick={stop}
      >
        <IconSquareFilled />
        Stop and upload
      </button>
    </footer>
  );
}
