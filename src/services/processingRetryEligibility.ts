import type { MeetingHistory } from "../types/db";
import {
  type ProcessingRetryEligibility,
  type ProcessingRetryIneligibleReason,
  type ProcessingRetryJob,
  type ProcessingRetryStage,
} from "../types/meetingProcessingRetry";
import type { MeetingProcessingOutcome } from "../types/meetingProcessing";
import {
  originalPublicationUnsettled,
  publicationSnapshot,
} from "../types/meetingPublication";
import { readMeetingUpdateRevisions } from "../types/meetingUpdateDelivery";
import { isPersonalMeeting } from "../utils/meetingOwnership";

const ALL_STAGES: readonly ProcessingRetryStage[] = [
  "transcription",
  "notes",
  "summary",
];

export function notesEditedByPerson(
  history: Pick<MeetingHistory, "notesVersion" | "notesHistory">,
): boolean {
  const { notesVersion } = readMeetingUpdateRevisions({
    notesVersion: history.notesVersion,
  });
  for (let version = 2; version <= notesVersion; version++) {
    const entry = history.notesHistory?.find(
      (candidate) => candidate.version === version,
    );
    if (entry?.source?.type !== "processing_retry") return true;
  }
  return false;
}

export function hasUsableTranscript(
  history: MeetingHistory,
  processing: MeetingProcessingOutcome,
): boolean {
  return (
    Boolean(history.transcriptS3Key) &&
    (processing.transcription === "ready" ||
      processing.transcription === "partial")
  );
}

/** The row cannot tell an ASR partial from a capture partial, so only the first retry may probe it. */
function partialAlreadyProbed(retry: ProcessingRetryJob | undefined): boolean {
  return (
    retry?.status === "succeeded" || retry?.failureReason === "nothing_to_retry"
  );
}

function selectStages(history: MeetingHistory): ProcessingRetryStage[] {
  const processing = history.processing ?? {};
  const generationFailed =
    processing.notes === "failed" || processing.summary === "failed";
  if (
    processing.transcription === "failed" ||
    (generationFailed && !hasUsableTranscript(history, processing))
  )
    return [...ALL_STAGES];
  if (
    processing.transcription === "partial" &&
    !partialAlreadyProbed(history.processingRetry)
  )
    return [...ALL_STAGES];
  if (processing.notes === "failed") return ["notes", "summary"];
  if (processing.summary === "failed") return ["summary"];
  return [];
}

function transcriptSourceFor(
  history: MeetingHistory,
  stages: ProcessingRetryStage[],
): ProcessingRetryJob["transcriptSource"] | undefined {
  if (!stages.includes("transcription")) return "existing";
  if (history.checkpoint) return "checkpoint";
  return history.audioS3Key ? "mixed" : undefined;
}

function lifecycleBlock(
  history: MeetingHistory,
): ProcessingRetryIneligibleReason | undefined {
  if (isPersonalMeeting(history)) return "personal_meeting";
  if (originalPublicationUnsettled(publicationSnapshot(history)))
    return "processing_in_progress";
  // A lifecycle version 2 row is terminal while its finish pipeline still owns it.
  if (history.lifecycleVersion === 2 && history.finish)
    return "processing_in_progress";
  if (!history.processing) return "no_processing_record";
  const status = history.processingRetry?.status;
  if (status === "queued" || status === "running") return "job_active";
  return undefined;
}

function hasStoredNotes(history: MeetingHistory): boolean {
  return Boolean(history.notes?.trim());
}

function emptyStagesReason(
  history: MeetingHistory,
): ProcessingRetryIneligibleReason {
  return history.processing?.transcription === "partial"
    ? "capture_incomplete"
    : "nothing_failed";
}

/** A summary-only retry summarizes the stored notes, so it needs some. */
function summaryLacksNotes(
  history: MeetingHistory,
  stages: ProcessingRetryStage[],
): boolean {
  const summaryOnly = stages.length === 1 && stages[0] === "summary";
  return summaryOnly && !hasStoredNotes(history);
}

export function getProcessingRetryEligibility(
  history: MeetingHistory,
): ProcessingRetryEligibility {
  const blocked = lifecycleBlock(history);
  if (blocked) return { eligible: false, reason: blocked };
  const stages = selectStages(history);
  if (stages.length === 0)
    return { eligible: false, reason: emptyStagesReason(history) };
  const transcriptSource = transcriptSourceFor(history, stages);
  if (!transcriptSource || summaryLacksNotes(history, stages))
    return { eligible: false, reason: "source_missing" };
  const replacesNotes = stages.includes("notes") && hasStoredNotes(history);
  if (replacesNotes && notesEditedByPerson(history))
    return { eligible: false, reason: "notes_edited" };
  return {
    eligible: true,
    stages,
    transcriptSource,
    requiresReplaceConfirm: replacesNotes,
  };
}
