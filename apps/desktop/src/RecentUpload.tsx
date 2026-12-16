import type { MouseEvent } from "react";

export type UploadJob = {
  uploadId: string;
  status:
    | "pending_upload"
    | "queued"
    | "processing"
    | "complete"
    | "failed"
    | "paused";
  errorMessage?: string;
  meetingGuildId?: string;
  channelIdTimestamp?: string;
  segmentCount?: number;
  uploadedSegmentCount?: number;
  processedSegmentCount?: number;
};

const isProcessingJob = (job?: UploadJob | null) =>
  job?.status === "pending_upload" ||
  job?.status === "queued" ||
  job?.status === "processing";

const uploadStatusCopy = (
  job: UploadJob,
  meetingUrl?: string,
  completeMissingLinkTimedOut = false,
) => {
  if (job.status === "complete" && meetingUrl) return "Your meeting is ready.";
  if (job.status === "complete" && completeMissingLinkTimedOut) {
    return "Your meeting is ready, but Chronote could not get a direct link.";
  }
  if (job.status === "complete") {
    return "Your meeting is ready, but Chronote is still syncing the link.";
  }
  if (job.status === "paused") return "Draft paused.";
  if (job.status === "failed") return "Processing failed.";
  if (meetingUrl) return "Your meeting is processing. You can open it now.";
  return "Processing your meeting. This will update when notes are ready.";
};

function openPortalUrl(portalBaseUrl: string) {
  return `${portalBaseUrl.replace(/\/$/, "")}/portal/meetings`;
}

type RecentUploadProps = {
  job: UploadJob | null;
  meetingUrl?: string;
  portalBaseUrl: string;
  completeMissingLinkTimedOut: boolean;
  openExternalUrl: (event: MouseEvent<HTMLAnchorElement>, url: string) => void;
};

export function RecentUpload({
  job,
  meetingUrl,
  portalBaseUrl,
  completeMissingLinkTimedOut,
  openExternalUrl,
}: RecentUploadProps) {
  const portalUrl = openPortalUrl(portalBaseUrl);
  const portalLink = (
    <a
      className="meeting-link"
      href={portalUrl}
      target="_blank"
      rel="noreferrer"
      onClick={(event) => openExternalUrl(event, portalUrl)}
    >
      Open Chronote meetings
    </a>
  );
  if (!job)
    return (
      <>
        <p>No desktop uploads in this session yet.</p>
        {portalLink}
      </>
    );
  const waitingForLink = job.status === "complete" && !meetingUrl;
  return (
    <>
      <p>{uploadStatusCopy(job, meetingUrl, completeMissingLinkTimedOut)}</p>
      {job.errorMessage ? <p className="error">{job.errorMessage}</p> : null}
      {meetingUrl ? (
        <a
          className="meeting-link"
          href={meetingUrl}
          target="_blank"
          rel="noreferrer"
          onClick={(event) => openExternalUrl(event, meetingUrl)}
        >
          Open created meeting
        </a>
      ) : null}
      {isProcessingJob(job) && !meetingUrl ? (
        <p className="message">Checking processing status...</p>
      ) : null}
      {isProcessingJob(job) && job.segmentCount ? (
        <p className="message">
          Processed {job.processedSegmentCount ?? 0}/{job.segmentCount}{" "}
          recording segments.
        </p>
      ) : null}

      {waitingForLink && !completeMissingLinkTimedOut ? (
        <p className="message">Checking status again...</p>
      ) : null}
      {waitingForLink && completeMissingLinkTimedOut ? portalLink : null}
    </>
  );
}
