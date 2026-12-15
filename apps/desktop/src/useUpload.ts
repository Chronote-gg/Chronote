import { useEffect, useState } from "react";
import { invoke } from "./desktopBridge";
import { buildPortalMeetingUrl } from "../../../src/utils/portalLinks";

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
export type UploadResult = { job: UploadJob };

export function meetingPath(serverId: string, id: string) {
  return buildPortalMeetingUrl({
    baseUrl: "",
    guildId: serverId,
    meetingId: id,
  });
}

function linkFor(job: UploadJob | null) {
  if (
    job?.status === "paused" ||
    !job?.meetingGuildId ||
    !job.channelIdTimestamp
  )
    return;
  return { serverId: job.meetingGuildId, id: job.channelIdTimestamp };
}

export function uploadCopy(job: UploadJob, linked: boolean, timedOut: boolean) {
  if (job.status === "paused") return "Draft paused.";
  if (job.status === "failed") return "Processing failed.";
  if (timedOut && job.status !== "complete")
    return "Processing is taking longer than usual. Check again or find your meeting in My meetings.";
  if (job.status !== "complete")
    return linked
      ? "Your meeting is processing. You can open it now."
      : "Processing your meeting. This will update when notes are ready.";
  if (linked) return "Your meeting is ready.";
  return timedOut
    ? "Your meeting is ready, but Chronote could not get a direct link."
    : "Your meeting is ready, but Chronote is still syncing the link.";
}

export function useUpload(apiBaseUrl: string) {
  const [job, setJob] = useState<UploadJob | null>(null);
  const [failures, setFailures] = useState(0);
  const [timedOut, setTimedOut] = useState(false);
  const [revision, setRevision] = useState(0);
  const link = linkFor(job);
  const awaitingLink = job?.status === "complete" && !link;
  const id = job?.uploadId;
  const processing =
    job?.status === "processing" ||
    job?.status === "pending_upload" ||
    job?.status === "queued";
  const polling = (processing || awaitingLink) && !timedOut;

  useEffect(() => {
    if (!polling) return;
    const timer = window.setTimeout(
      () => setTimedOut(true),
      awaitingLink ? 30000 : 15 * 60 * 1000,
    );
    return () => window.clearTimeout(timer);
  }, [awaitingLink, id, polling, revision]);

  useEffect(() => {
    if (!polling || !id || failures >= 4) return;
    let current = true;
    const timer = window.setTimeout(
      () => {
        void invoke<UploadResult>("get_upload_status", {
          apiBaseUrl,
          uploadId: id,
        })
          .then((result) => {
            if (!current) return;
            if (result.job.uploadId !== id) {
              setFailures((n) => n + 1);
              return;
            }
            setFailures(0);
            setJob(result.job);
          })
          .catch(() => {
            if (current) setFailures((n) => n + 1);
          });
      },
      2000 * 2 ** failures,
    );
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [apiBaseUrl, failures, id, job, polling, revision]);

  function check() {
    setFailures(0);
    setTimedOut(false);
    setRevision((n) => n + 1);
  }
  function receive(next: UploadJob | null) {
    check();
    setJob(next);
  }
  return {
    job,
    link,
    timedOut,
    processing,
    offline: failures > 0,
    check,
    receive,
  };
}
export type UploadState = ReturnType<typeof useUpload>;
