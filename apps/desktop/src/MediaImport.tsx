import {
  IconCloudUpload,
  IconFileMusic,
  IconMovie,
  IconX,
} from "@tabler/icons-react";
import { MeetingFields, fieldError } from "./MeetingFields";
import { PortalLink } from "./StudioParts";
import { UploadNotice } from "./RecordingStudio";
import type { MeetingKey } from "./library";
import type { MediaFile, FileSummary } from "./useMediaFile";
import type { Recorder } from "./useRecorder";
import type { Session } from "./session";

const fileSize = (bytes: number) =>
  bytes >= 1024 * 1024
    ? (bytes / (1024 * 1024)).toLocaleString(undefined, {
        maximumFractionDigits: 1,
      }) + " MB"
    : Math.ceil(bytes / 1024).toLocaleString() + " KB";

function SelectedFile({ file }: { file: FileSummary }) {
  const Icon = /\.(mp4|mov|webm)$/i.test(file.name) ? IconMovie : IconFileMusic;
  return (
    <>
      <span className="media-art">
        <Icon />
      </span>
      <div className="media-name">
        <strong title={file.name}>{file.name}</strong>
        <small>{fileSize(file.size)} · Original stays on your computer</small>
      </div>
    </>
  );
}

function ImportProgress({ percent }: { percent: number }) {
  const label =
    percent === 100
      ? "Confirming your meeting…"
      : percent
        ? "Uploading · " + percent + "%"
        : "Preparing upload…";
  return (
    <div className="file-progress">
      <progress aria-label="File upload" max={100} value={percent} />
      <span role="status">{label}</span>
    </div>
  );
}

export function FilePicker({
  media,
  locked,
  importing,
}: {
  media: Pick<MediaFile, "file" | "choose" | "clear" | "percent">;
  locked: boolean;
  importing: boolean;
}) {
  const { file, percent } = media;
  return (
    <div className="media-choice">
      <div className="row file-body">
        {file ? (
          <SelectedFile file={file} />
        ) : (
          <>
            <span className="media-art">
              <IconCloudUpload />
            </span>
            <div className="media-name">
              <strong>Audio or video</strong>
              <small>MP3, M4A, WAV, MP4, MOV or WebM · Up to 500 MB</small>
            </div>
          </>
        )}
        {!importing ? (
          <div className="row file-actions">
            {!file?.confirming ? (
              <button
                className="secondary-button"
                onClick={media.choose}
                disabled={locked}
              >
                {file ? "Change file" : "Choose file"}
              </button>
            ) : null}
            {file ? (
              <button
                className="icon"
                title="Remove selection"
                aria-label="Remove selection"
                onClick={media.clear}
                disabled={locked}
              >
                <IconX />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {importing ? (
        <ImportProgress percent={file?.confirming ? 100 : percent} />
      ) : null}
    </div>
  );
}

function ImportForm({
  recorder,
  allowed,
}: {
  recorder: Recorder;
  allowed: boolean;
}) {
  const { media, active, busy, work } = recorder;
  const { file, title, tags, issue } = media;
  const locked = !allowed || active || busy;
  const importing = work === "importing";
  return (
    <>
      <FilePicker media={media} locked={locked} importing={importing} />
      <MeetingFields
        title={title}
        tags={tags}
        disabled={locked || Boolean(file?.confirming)}
        onTitleChange={media.setTitle}
        onTagsChange={media.setTags}
      />
      {issue ? (
        <p className="error" role="alert">
          {issue}
        </p>
      ) : null}
      <div className="media-action row wrap">
        <small>
          {importing
            ? "Keep Chronote open until the upload is confirmed."
            : file?.confirming
              ? "Retry checks the same meeting without sending the file again."
              : "Only upload media you have permission to use."}
        </small>
        <button
          className="primary push"
          onClick={media.upload}
          disabled={locked || !file || Boolean(fieldError(title, tags))}
        >
          <IconCloudUpload />
          {importing
            ? "Uploading…"
            : file?.confirming
              ? "Check original upload"
              : "Upload and process"}
        </button>
      </div>
    </>
  );
}

export function MediaImport({
  session,
  recorder,
  open,
}: {
  session: Session;
  recorder: Recorder;
  open: (item: MeetingKey) => void;
}) {
  const allowed = Boolean(
    session.user?.scopes.includes("personal_uploads:write"),
  );
  const showResult = recorder.media.jobId === recorder.upload.job?.uploadId;
  return (
    <section className="ready-page import-page scroll">
      <div className="location">
        My meetings <span>/</span> Personal
      </div>
      <div className="row wrap import-head">
        <h1>Upload media</h1>
        <PortalLink session={session} path="/portal/upload" className="push">
          Upload in browser
        </PortalLink>
      </div>
      <p className="file-intro">
        Turn a saved recording into a personal meeting with notes and a
        transcript.
      </p>
      {showResult ? (
        <UploadNotice recorder={recorder} session={session} open={open} />
      ) : null}
      {!allowed ? (
        <p className="message">
          Sign out and reconnect to allow uploads from Desktop.
        </p>
      ) : null}
      {recorder.active ? (
        <p className="message">
          Finish recording before uploading a file here. Your recording is still
          running.
        </p>
      ) : null}
      <ImportForm recorder={recorder} allowed={allowed} />
    </section>
  );
}
