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
    (row.status !== "processing" && !row.finish)
  )
    return;
  if (row.status === "starting" || row.status === "in_progress") return;
  const claim = await repo.claim(
    row,
    randomUUID(),
    Math.floor(Date.now() / 1000),
  );
  if (claim)
    await finishMeeting(
      claim,
      async (signal) => loadRecoveryFinishInput(claim.history, signal),
      { signal },
    );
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

export async function finishCheckpointAudio(
  key: FinishWakeup,
  jobId: string,
  signal: AbortSignal,
) {
  const row = await getMeetingFinishRepository().read(key);
  const checkpoint = row?.checkpoint,
    job = row?.recordingJob;
  if (
    !row ||
    row.meetingId !== key.meetingId ||
    !checkpoint ||
    !job ||
    job.id !== jobId ||
    job.state !== "pending" ||
    row.audioS3Key
  )
    return;
  try {
    await renderRecordingJob(key, checkpoint, job, signal);
  } catch (error) {
    // The stream retries failures. Fence each failure against concurrent
    // success and replacement jobs, preserving an outcome after the budget.
    const failedAttempts = (job.failedAttempts ?? 0) + 1;
    const state = failedAttempts >= 3 ? "failed" : "pending";
    const recorded = await getMeetingFinishRepository().recordRecordingFailure(
      key,
      key.meetingId,
      job,
      { ...job, failedAttempts, state },
    );
    if (recorded && state === "failed")
      console.error("Checkpoint recording retries exhausted", {
        meetingId: key.meetingId,
      });
    throw error;
  }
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
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
