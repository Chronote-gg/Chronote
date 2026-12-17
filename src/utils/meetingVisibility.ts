import type { MeetingHistory } from "../types/db";
import { isPersonalMeeting } from "./meetingOwnership";

type MeetingVisibilityRecord = Pick<
  MeetingHistory,
  | "guildId"
  | "ownershipScope"
  | "restrictedUserIds"
  | "readerRoleIds"
  | "additionalReaderIds"
>;

export function isRestrictedGuildMeeting(meeting: MeetingVisibilityRecord) {
  return !isPersonalMeeting(meeting) && meeting.restrictedUserIds !== undefined;
}

// Automatic context follows the source meeting's selection, independent of the next audience.
export function canUseMeetingContext(
  guildId: string,
  source: MeetingVisibilityRecord,
) {
  return (
    source.guildId === guildId &&
    isPersonalMeeting(source) === isPersonalMeeting({ guildId }) &&
    !isRestrictedGuildMeeting(source)
  );
}

export function isExplicitMeetingReader(
  meeting: MeetingVisibilityRecord,
  userId: string,
) {
  return (
    !isPersonalMeeting(meeting) &&
    meetingReaders(meeting).userIds.includes(userId)
  );
}

export type MeetingReaders = {
  mode: "selected" | "inherit";
  userIds: string[];
  roleIds: string[];
};

export function meetingReaders(
  meeting: MeetingVisibilityRecord,
): MeetingReaders {
  const selected = isRestrictedGuildMeeting(meeting);
  return {
    mode: selected ? "selected" : "inherit",
    userIds:
      (selected ? meeting.restrictedUserIds : meeting.additionalReaderIds) ??
      [],
    roleIds: meeting.readerRoleIds ?? [],
  };
}

export function meetingReaderFields(readers: MeetingReaders) {
  const selected = readers.mode === "selected";
  return {
    restrictedUserIds: selected ? readers.userIds : undefined,
    additionalReaderIds: selected ? [] : readers.userIds,
    readerRoleIds: readers.roleIds,
  };
}

export function hasMeetingRole(
  meeting: MeetingVisibilityRecord,
  roleIds: string[],
) {
  return (
    !isPersonalMeeting(meeting) &&
    Boolean(meeting.readerRoleIds?.some((role) => roleIds.includes(role)))
  );
}
