import { writeClaimedPersonalHistory } from "./personalMediaClaimedHistory";
import { requireUnpausedPersonalMediaUpload } from "./personalMediaUploadStatusService";
import {
  buildJobMeetingKey,
  buildPersonalUploadParticipants,
  PERSONAL_UPLOAD_CHANNEL_ID,
} from "./personalUploadMeetingIdentity";
import { assertNotionOutcomeKnown } from "./notionOperationLifetime";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { MeetingHistory, PersonalMediaUploadJobRecord } from "../types/db";
import { MEETING_STATUS } from "../types/meetingLifecycle";
import { PERSONAL_MEDIA_UPLOAD_MAX_PROCESSING_ATTEMPTS } from "../constants";
import { getMeetingHistoryService } from "./meetingHistoryService";
import { personalMediaClaimForJob } from "../db";
import { ensureTempBaseDir } from "./tempFileService";
import { maybeAutoExportCompletedMeeting } from "./notionAutomationService";
import {
  listPersonalRecordingUploadSegments,
  markPersonalRecordingUploadSegmentsFailed,
  updateClaimedPersonalMediaUploadJobRecord,
} from "./personalMediaUploadService";
import {
  recordPersonalUploadTerminal,
  withPersonalUploadProcessingTrace,
  type PersonalUploadTerminalFacts,
} from "../observability/personalUploadTrace";
import {
  assertPersonalProcessingActive,
  buildProviderFailureObservation,
  personalUploadSignal,
  startPersonalUploadAttempt,
} from "./personalUploadAttempt";
import {
  processPersonalMediaContent,
  PersonalUploadProcessingError,
  type PersonalUploadProcessingResult,
} from "./personalUploadContent";
import { summarizeRecordingSegmentProgress } from "./personalRecordingSources";

export {
  resolveTranscriptionInputs,
  transcribeAudioFiles,
} from "./personalUploadTranscription";

type PersonalUploadMeetingIdentity = ReturnType<typeof buildJobMeetingKey>;

async function writeClaimedHistory(
  job: PersonalMediaUploadJobRecord,
  history: MeetingHistory,
  instanceId: string,
  terminalJob?: PersonalMediaUploadJobRecord,
  onDurable?: () => void,
) {
  return writeClaimedPersonalHistory({
    job,
    history,
    instanceId,
    terminalJob,
    onDurable,
    assertActive: assertPersonalProcessingActive,
    observeFailure: buildProviderFailureObservation,
  });
}

const writeProcessingMeeting = async (
  job: PersonalMediaUploadJobRecord,
  instanceId: string,
) => {
  const identity = buildJobMeetingKey(job);
  await writeClaimedHistory(
    job,
    {
      guildId: identity.guildId,
      channelId_timestamp: identity.channelIdTimestamp,
      meetingId: identity.meetingId,
      channelId: PERSONAL_UPLOAD_CHANNEL_ID,
      timestamp: identity.timestamp,
      tags: job.tags,
      participants: buildPersonalUploadParticipants(job),
      duration: job.durationSeconds ?? 0,
      transcribeMeeting: true,
      generateNotes: true,
      ownershipScope: "personal",
      ownerUserId: job.ownerUserId,
      meetingCreatorId: job.ownerUserId,
      status: MEETING_STATUS.PROCESSING,
      meetingName: job.title,
    },
    instanceId,
  );
  return identity;
};

export async function createPersonalMediaProcessingMeeting(
  job: PersonalMediaUploadJobRecord,
  instanceId: string,
  signal?: AbortSignal,
) {
  await requireUnpausedPersonalMediaUpload(job);
  job = startPersonalUploadAttempt(job, signal);
  const identity = await writeProcessingMeeting(job, instanceId);
  const next = {
    ...job,
    meetingGuildId: identity.guildId,
    meetingId: identity.meetingId,
    channelId_timestamp: identity.channelIdTimestamp,
    updatedAt: new Date().toISOString(),
  };
  assertPersonalProcessingActive(job);
  if (!(await updateClaimedPersonalMediaUploadJobRecord(next, instanceId)))
    throw new Error("Personal processing claim lost");
  return next;
}

const buildNotesHistory = (
  notes: string,
  ownerUserId: string,
  completedAt: string,
) => {
  if (!notes) return undefined;

  return [
    {
      version: 1,
      notes,
      editedBy: ownerUserId,
      editedAt: completedAt,
    },
  ];
};

const buildCompletedMeetingHistory = (
  job: PersonalMediaUploadJobRecord,
  identity: PersonalUploadMeetingIdentity,
  result: PersonalUploadProcessingResult,
  completedAt: string,
): MeetingHistory => ({
  guildId: identity.guildId,
  channelId_timestamp: identity.channelIdTimestamp,
  meetingId: identity.meetingId,
  channelId: PERSONAL_UPLOAD_CHANNEL_ID,
  timestamp: identity.timestamp,
  tags: job.tags,
  notes: result.notes,
  meetingName: result.meetingName,
  summarySentence: result.summaries.summarySentence,
  summaryLabel: result.summaries.summaryLabel,
  participants: buildPersonalUploadParticipants(job),
  duration: result.durationSeconds,
  transcribeMeeting: true,
  generateNotes: true,
  ownershipScope: "personal",
  ownerUserId: job.ownerUserId,
  meetingCreatorId: job.ownerUserId,
  status: MEETING_STATUS.COMPLETE,
  notesVersion: result.notes ? 1 : undefined,
  notesLastEditedBy: result.notes ? job.ownerUserId : undefined,
  notesLastEditedAt: result.notes ? completedAt : undefined,
  notesHistory: buildNotesHistory(result.notes, job.ownerUserId, completedAt),
  transcriptS3Key: result.transcriptS3Key,
  audioS3Key: result.audioS3Key,
  processing: result.processing,
});

const markPersonalMediaUploadComplete = async (
  job: PersonalMediaUploadJobRecord,
  identity: PersonalUploadMeetingIdentity,
  result: PersonalUploadProcessingResult,
  completedAt: string,
  instanceId: string,
  history: MeetingHistory,
  onDurable?: () => void,
) =>
  writeClaimedHistory(
    job,
    history,
    instanceId,
    {
      ...job,
      status: "complete",
      meetingGuildId: identity.guildId,
      meetingId: identity.meetingId,
      channelId_timestamp: identity.channelIdTimestamp,
      durationSeconds: result.durationSeconds,
      segmentCount: result.segmentCount ?? job.segmentCount,
      uploadedSegmentCount:
        result.uploadedSegmentCount ?? job.uploadedSegmentCount,
      processedSegmentCount:
        result.processedSegmentCount ?? job.processedSegmentCount,
      errorMessage: undefined,
      retryable: undefined,
      claimExpiresAt: undefined,
      processingOwnerInstanceId: undefined,
      completedAt,
      updatedAt: completedAt,
    },
    onDurable,
  );

const markPersonalMediaUploadFailed = async (
  job: PersonalMediaUploadJobRecord,
  error: unknown,
  instanceId: string,
) => {
  const now = new Date().toISOString();
  const attempts = job.attempts ?? 1;
  const retryable = attempts < PERSONAL_MEDIA_UPLOAD_MAX_PROCESSING_ATTEMPTS;
  assertPersonalProcessingActive(job);
  const updated = await updateClaimedPersonalMediaUploadJobRecord(
    {
      ...job,
      status: retryable ? "queued" : "failed",
      errorMessage:
        error instanceof Error ? error.message : "Processing failed.",
      retryable,
      claimExpiresAt: undefined,
      processingOwnerInstanceId: undefined,
      queuedAt: retryable ? now : job.queuedAt,
      updatedAt: now,
    },
    instanceId,
  );
  if (!updated) throw new Error("Personal processing claim lost");
};

const writeTerminalFailureMeeting = async (
  job: PersonalMediaUploadJobRecord,
  error: unknown,
  instanceId: string,
) => {
  const attempts = job.attempts ?? 1;
  if (attempts < PERSONAL_MEDIA_UPLOAD_MAX_PROCESSING_ATTEMPTS) return;

  const identity = buildJobMeetingKey(job);
  const existing = await getMeetingHistoryService(
    identity.guildId,
    identity.channelIdTimestamp,
  );
  if (
    existing?.status === MEETING_STATUS.COMPLETE &&
    existing.processing?.transcription &&
    existing.processing.transcription !== "failed"
  ) {
    return;
  }
  const processing =
    error instanceof PersonalUploadProcessingError
      ? error.processing
      : ({
          notes: "skipped",
          summary: "skipped",
        } as const);
  await writeClaimedHistory(
    job,
    {
      ...(existing ?? {
        guildId: identity.guildId,
        channelId_timestamp: identity.channelIdTimestamp,
        meetingId: identity.meetingId,
        channelId: PERSONAL_UPLOAD_CHANNEL_ID,
        timestamp: identity.timestamp,
        participants: buildPersonalUploadParticipants(job),
        duration: job.durationSeconds ?? 0,
        transcribeMeeting: true,
        generateNotes: true,
        ownershipScope: "personal" as const,
        ownerUserId: job.ownerUserId,
        meetingCreatorId: job.ownerUserId,
      }),
      status: MEETING_STATUS.COMPLETE,
      processing,
    },
    instanceId,
  );
};

const readTerminalSegmentCounts = async (job: PersonalMediaUploadJobRecord) => {
  if (job.uploadOrigin !== "desktop_recording") {
    return { processedSegmentCount: 0, segmentCount: 0 };
  }
  try {
    return summarizeRecordingSegmentProgress(
      await listPersonalRecordingUploadSegments(job.uploadId),
    );
  } catch (error) {
    console.error("Failed to read terminal personal upload segment progress", {
      uploadId: job.uploadId,
      error: buildProviderFailureObservation(error),
    });
    // Keep the last observed counts. Null explicitly means no count was available.
    return {
      processedSegmentCount: job.processedSegmentCount ?? null,
      segmentCount: job.segmentCount ?? null,
    };
  }
};

const buildFailedUploadTerminalFacts = async (
  job: PersonalMediaUploadJobRecord,
  resolvedError: unknown,
  result: PersonalUploadProcessingResult | undefined,
): Promise<PersonalUploadTerminalFacts> => {
  const progress = await readTerminalSegmentCounts(job);
  return {
    processing:
      resolvedError instanceof PersonalUploadProcessingError
        ? resolvedError.processing
        : {
            notes: "skipped",
            summary: "skipped",
          },
    failedChunks:
      resolvedError instanceof PersonalUploadProcessingError
        ? resolvedError.failedChunks
        : 0,
    processedSegmentCount:
      result?.processedSegmentCount ?? progress.processedSegmentCount,
    segmentCount: result?.segmentCount ?? progress.segmentCount,
    jobStatus: "failed",
  };
};

export async function processPersonalMediaUpload(
  job: PersonalMediaUploadJobRecord,
  instanceId: string,
  signal?: AbortSignal,
  onDurable?: () => void,
) {
  await requireUnpausedPersonalMediaUpload(job);

  job = startPersonalUploadAttempt(job, signal);
  assertPersonalProcessingActive(job);
  await withPersonalUploadProcessingTrace(job, async () => {
    const tempRoot = await ensureTempBaseDir();
    const workDir = path.join(
      tempRoot,
      "personal-upload",
      job.uploadId,
      `attempt-${job.attempts}`,
    );
    await fs.mkdir(workDir, { recursive: true });
    let terminalFacts: PersonalUploadTerminalFacts | undefined;
    let result: PersonalUploadProcessingResult | undefined;
    try {
      result = await processPersonalMediaContent(job, workDir, instanceId);
      const identity = buildJobMeetingKey(job);
      const completedAt = new Date().toISOString();
      const meetingHistory = buildCompletedMeetingHistory(
        job,
        identity,
        result,
        completedAt,
      );
      const committed = await markPersonalMediaUploadComplete(
        job,
        identity,
        result,
        completedAt,
        instanceId,
        meetingHistory,
        onDurable,
      );
      assertPersonalProcessingActive(job);
      try {
        await maybeAutoExportCompletedMeeting(committed, signal);
      } catch (error) {
        assertNotionOutcomeKnown(error, signal);
        console.error(
          "Failed to export completed personal meeting",
          buildProviderFailureObservation(error),
        );
      }
      terminalFacts = {
        processing: result.processing,
        failedChunks: result.failedChunks,
        processedSegmentCount: result.processedSegmentCount ?? 0,
        segmentCount: result.segmentCount ?? 0,
        jobStatus: "complete",
      };
    } catch (error) {
      assertNotionOutcomeKnown(error, signal);
      assertPersonalProcessingActive(job);
      if (job.uploadOrigin === "desktop_recording") {
        await markPersonalRecordingUploadSegmentsFailed(
          job.uploadId,
          error,
          personalMediaClaimForJob(job, instanceId),
          personalUploadSignal(job),
        );
      }
      const resolvedError = result
        ? new PersonalUploadProcessingError(
            error,
            result.processing,
            result.failedChunks,
          )
        : error;
      try {
        await writeTerminalFailureMeeting(job, resolvedError, instanceId);
      } catch (historyError) {
        console.error("Failed to finalize personal upload meeting history", {
          uploadId: job.uploadId,
          error: buildProviderFailureObservation(historyError),
        });
        throw historyError;
      }
      await markPersonalMediaUploadFailed(job, error, instanceId);
      onDurable?.();
      console.error("Failed to process personal media upload", {
        uploadId: job.uploadId,
        error: buildProviderFailureObservation(error),
      });
      if (
        (job.attempts ?? 1) >= PERSONAL_MEDIA_UPLOAD_MAX_PROCESSING_ATTEMPTS
      ) {
        terminalFacts = await buildFailedUploadTerminalFacts(
          job,
          resolvedError,
          result,
        );
      }
    } finally {
      if (terminalFacts) {
        recordPersonalUploadTerminal(job.uploadId, terminalFacts);
      }
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });
}
