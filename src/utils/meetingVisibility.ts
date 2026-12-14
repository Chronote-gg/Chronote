import type { MeetingHistory } from "../types/db";
import { isPersonalMeeting } from "./meetingOwnership";

type MeetingVisibilityRecord = Pick<
  MeetingHistory,
  "guildId" | "ownershipScope" | "restrictedUserIds"
>;

export function isRestrictedGuildMeeting(meeting: MeetingVisibilityRecord) {
  return !isPersonalMeeting(meeting) && meeting.restrictedUserIds !== undefined;
}

export function isExplicitMeetingReader(
  meeting: MeetingVisibilityRecord,
  userId: string,
) {
  return (
    isRestrictedGuildMeeting(meeting) &&
    Array.isArray(meeting.restrictedUserIds) &&
    meeting.restrictedUserIds.includes(userId)
  );
}
