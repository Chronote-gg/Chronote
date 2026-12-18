import type { MeetingHistory } from "../types/db";
import { MEETING_STATUS } from "../types/meetingLifecycle";

type Deletable = Pick<MeetingHistory, "deletedAt">;

/**
 * A permanently deleted meeting keeps its MeetingHistory row as a content-free
 * stub so usage counting still sees its duration. Every read except usage
 * treats that stub as missing.
 */
export const isDeletedMeeting = (row: Deletable) => row.deletedAt !== undefined;

export const visibleMeeting = <T extends Deletable>(row: T | undefined) =>
  row && !isDeletedMeeting(row) ? row : undefined;

export const visibleMeetings = <T extends Deletable>(rows: T[]) =>
  rows.filter((row) => !isDeletedMeeting(row));

/** Condition for any write that must never touch a deleted stub. */
export const MEETING_NOT_DELETED_CONDITION = "attribute_not_exists(deletedAt)";

const UNDELETABLE_STATUSES = new Set<MeetingHistory["status"]>([
  MEETING_STATUS.STARTING,
  MEETING_STATUS.IN_PROGRESS,
  MEETING_STATUS.PROCESSING,
]);

/**
 * Background writers that can still touch a finished meeting's S3 folders or
 * Discord posts, each with the lease that marks it in flight. A live lease
 * refuses the delete; an expired lease belongs to a worker that is gone, so
 * it never keeps a meeting undeletable. Work that is queued but unclaimed is
 * cancelled instead: the stub put pins the state it observed (see
 * `deletedStubPins`), so a claim taken after the read fails the put.
 */
type InFlightWriters = Pick<
  MeetingHistory,
  "updateDelivery" | "processingRetry" | "recordingJob"
>;

function deliveryClaimLive(row: InFlightWriters, nowSeconds: number) {
  const progress = row.updateDelivery?.progress;
  if (
    progress?.kind !== "running" &&
    progress?.kind !== "reconciling" &&
    progress?.kind !== "uncertain"
  )
    return false;
  return progress.claim.leaseExpiresAt >= nowSeconds;
}

const leaseLive = (expiresAt: number | undefined, nowSeconds: number) =>
  expiresAt !== undefined && expiresAt >= nowSeconds;

/** What the stub put re-checks so work claimed after the read fails it. */
export type DeletedStubPins = {
  deliveryRevision: string | undefined;
  processingRetry: MeetingHistory["processingRetry"];
  recordingJob: MeetingHistory["recordingJob"];
};

export const deletedStubPins = (row: InFlightWriters): DeletedStubPins => ({
  deliveryRevision: row.updateDelivery?.revision,
  processingRetry: row.processingRetry,
  recordingJob: row.recordingJob,
});

/**
 * Why a meeting cannot be deleted right now, or undefined when it can. Each
 * check is a writer that would otherwise put content back onto the stub, into
 * the emptied S3 folder or into Discord.
 */
export function meetingDeletionRefusal(
  row: Pick<MeetingHistory, "status" | "finish" | "publicationRepair"> &
    InFlightWriters,
  nowSeconds: number,
): string | undefined {
  // Capture, finish and the finish pipeline's delivery.
  if (UNDELETABLE_STATUSES.has(row.status) || row.finish !== undefined)
    return "This meeting is still being recorded or processed. Try again once it has finished.";
  // Operator republish; it settles or is cleared by the operator tool.
  if (row.publicationRepair?.kind === "running")
    return "This meeting is being republished. Try again in a few minutes.";
  // Discord edits after notes corrections, renames and retries.
  if (deliveryClaimLive(row, nowSeconds))
    return "Chronote is updating this meeting's Discord posts. Try again in a minute.";
  // Processing retry: writes transcript-retry-<job>.json into the folder.
  if (leaseLive(row.processingRetry?.claim?.leaseExpiresAt, nowSeconds))
    return "Chronote is reprocessing this meeting. Try again once it has finished.";
  // Checkpoint recording render: writes renders/<job>.mp3 into the folder.
  if (leaseLive(row.recordingJob?.renderClaim?.expiresAt, nowSeconds))
    return "Chronote is still preparing this meeting's audio. Try again in a few minutes.";
  return undefined;
}
