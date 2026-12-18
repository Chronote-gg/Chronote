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
 * Why a meeting cannot be deleted right now, or undefined when it can. A
 * meeting still being recorded, finished or republished would have content
 * written back onto the stub.
 */
export function meetingDeletionRefusal(
  row: Pick<MeetingHistory, "status" | "finish" | "publicationRepair">,
): string | undefined {
  if (UNDELETABLE_STATUSES.has(row.status) || row.finish !== undefined)
    return "This meeting is still being recorded or processed. Try again once it has finished.";
  if (row.publicationRepair?.kind === "running")
    return "This meeting is being republished. Try again in a few minutes.";
  return undefined;
}
