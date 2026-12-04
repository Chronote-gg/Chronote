import type { MeetingHistory } from "../types/db";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { getMeetingFinishRepository } from "../repositories/meetingFinishRepository";
import { finishMeeting } from "./meetingFinish";
import { loadRecoveryFinishInput } from "./meetingFinishInput";
import { createRecordingCheckpointService } from "./recordingCheckpointService";
import { renderCheckpointRecording } from "./recoveryTranscriptionProcessing";
import { uploadVerifiedObjectToS3 } from "./storageService";
import type { FinishWakeup } from "./dispatchNotesFinish";
import { checkpointRecordingKey, makeRecordingJob } from "./recordingJob";

export async function finishCheckpointNotes(
  key: FinishWakeup,
  signal: AbortSignal,
) {
  const repo = getMeetingFinishRepository();
  const row = await repo.read(key);
  if (
    !row ||
    row.meetingId !== key.meetingId ||
    !row.lifecycleVersion ||
    (row.finishWorkerVersions &&
      row.finishWorkerVersions.notes !==
        process.env.AWS_LAMBDA_FUNCTION_VERSION) ||
    (row.status !== "processing" && !row.finish)
  )
    return;
  if (row.status === "starting" || row.status === "in_progress") return;
  const claim = await repo.claim(
    row,
    randomUUID(),
    Math.floor(Date.now() / 1000),
  );
  if (claim) {
    if (
      claim.history.finishWorkerVersions?.notes !==
      row.finishWorkerVersions?.notes
    ) {
      await repo.releaseUnclaimed(claim);
      return;
    }
    if (row.finishWorkerVersions)
      logWorkerVersion("notes", key, row.finishWorkerVersions.notes);
    await finishMeeting(
      claim,
      async (signal) => loadRecoveryFinishInput(claim.history, signal),
      { signal },
    );
  }
}
function logWorkerVersion(
  phase: "notes" | "recording",
  key: FinishWakeup,
  version: string,
) {
  console.info("Checkpoint finish worker claimed job", {
    phase,
    meetingId: key.meetingId,
    version,
  });
}

function verifyRecordingBinding(
  key: FinishWakeup,
  checkpoint: NonNullable<MeetingHistory["checkpoint"]>,
  job: NonNullable<MeetingHistory["recordingJob"]>,
) {
  const jobId = job.id;
  if (
    checkpoint.capture.meetingId !== key.meetingId ||
    checkpoint.capture.guildId !== key.guildId ||
    checkpoint.capture.channelId_timestamp !== key.channelId_timestamp ||
    makeRecordingJob(checkpoint, job.omittedAudio).id !== jobId
  )
    throw new Error("Recording job lost its checkpoint binding");
}

const MAX_RENDER_ATTEMPTS = 3;
// Longer than the renderer's 15-minute Lambda timeout, including termination.
const RENDER_CLAIM_SECONDS = 16 * 60;

async function claimRecordingJob(
  repo: ReturnType<typeof getMeetingFinishRepository>,
  key: FinishWakeup,
  job: NonNullable<MeetingHistory["recordingJob"]>,
) {
  if (!job.rendererVersion) return job;
  const now = Math.floor(Date.now() / 1000);
  if ((job.renderClaim?.expiresAt ?? 0) > now) return undefined;
  const attempts = job.renderAttempts ?? 0;
  const claimed = {
    ...job,
    renderAttempts: attempts + 1,
    renderClaim: { owner: randomUUID(), expiresAt: now + RENDER_CLAIM_SECONDS },
  };
  if (attempts >= MAX_RENDER_ATTEMPTS) {
    if (
      await repo.compareAndSetRecordingJob(key, key.meetingId, job, {
        ...job,
        state: "failed",
        failedAt: now,
      })
    )
      console.error("Checkpoint recording retries exhausted", {
        meetingId: key.meetingId,
      });
    return undefined;
  }
  return (await repo.compareAndSetRecordingJob(
    key,
    key.meetingId,
    job,
    claimed,
  ))
    ? claimed
    : undefined;
}

export async function finishCheckpointAudio(
  key: FinishWakeup,
  jobId: string,
  signal: AbortSignal,
  rendererVersion?: string,
) {
  const repo = getMeetingFinishRepository();
  const row = await repo.read(key);
  const checkpoint = row?.checkpoint,
    job = row?.recordingJob;
  if (
    !row ||
    row.meetingId !== key.meetingId ||
    !checkpoint ||
    !job ||
    job.id !== jobId ||
    job.rendererVersion !== rendererVersion ||
    job.state !== "pending" ||
    row.audioS3Key
  )
    return;
  const claimed = await claimRecordingJob(repo, key, job);
  if (!claimed) return;
  if (rendererVersion) logWorkerVersion("recording", key, rendererVersion);
  try {
    await renderRecordingJob(key, checkpoint, claimed, signal);
  } catch (error) {
    await recordRenderFailure(repo, key, claimed);
    throw error;
  }
}

async function recordRenderFailure(
  repo: ReturnType<typeof getMeetingFinishRepository>,
  key: FinishWakeup,
  claimed: NonNullable<MeetingHistory["recordingJob"]>,
) {
  const { renderClaim, ...retry } = claimed;
  const failedAttempts = (retry.failedAttempts ?? 0) + 1;
  const attempts = renderClaim ? retry.renderAttempts : failedAttempts;
  const state = (attempts ?? 0) >= MAX_RENDER_ATTEMPTS ? "failed" : "pending";
  const recorded = await repo.compareAndSetRecordingJob(
    key,
    key.meetingId,
    claimed,
    {
      ...retry,
      failedAttempts,
      state,
      ...(renderClaim &&
        state === "failed" && { failedAt: Math.floor(Date.now() / 1000) }),
    },
  );
  if (recorded && state === "failed")
    console.error("Checkpoint recording retries exhausted", {
      meetingId: key.meetingId,
    });
}

async function renderRecordingJob(
  key: FinishWakeup,
  checkpoint: NonNullable<MeetingHistory["checkpoint"]>,
  job: NonNullable<MeetingHistory["recordingJob"]>,
  signal: AbortSignal,
) {
  verifyRecordingBinding(key, checkpoint, job);
  const jobId = job.id;
  const reader = createRecordingCheckpointService();
  const manifest = await reader.readMetadata(checkpoint, signal);
  const omitted = new Set(job.omittedAudio);
  const verified = manifest.artifacts
    .filter((item) => item.kind === "audio")
    .filter((_, i) => !omitted.has(i));
  if (!verified.length)
    return getMeetingFinishRepository().publishRecording(
      key,
      key.meetingId,
      jobId,
      undefined,
      job.renderClaim?.owner,
    );
  const directory = await fs.mkdtemp(path.join(tmpdir(), "checkpoint-mix-"));
  try {
    const output = await renderCheckpointRecording(
      { verified },
      reader,
      directory,
      signal,
    );
    if (!output) throw new Error("Recording did not render");
    // The render claim lasts longer than the Lambda instance and prevents
    // concurrent writes. Reuse the durable key if a prior upload was uncommitted.
    const objectKey = checkpointRecordingKey(checkpoint, jobId);
    const stored = await uploadVerifiedObjectToS3(
      objectKey,
      await fs.readFile(output),
      "audio/mpeg",
      { signal },
    );
    if (!stored) throw new Error("Recording was not stored");
    await getMeetingFinishRepository().publishRecording(
      key,
      key.meetingId,
      jobId,
      stored.key,
      job.renderClaim?.owner,
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
