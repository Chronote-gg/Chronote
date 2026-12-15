import { TRPCError } from "@trpc/server";
import type { MeetingHistory, MeetingAccessGrant } from "../types/db";
import {
  isPersonalMeeting,
  resolveMeetingOwnerUserId,
} from "../utils/meetingOwnership";
export const ensurePersonalMeetingOwner = (options: {
  meeting: MeetingHistory;
  userId: string;
}) => {
  if (!isPersonalMeeting(options.meeting)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Personal meeting required.",
    });
  }
  if (resolveMeetingOwnerUserId(options.meeting) !== options.userId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the meeting owner can manage personal sharing.",
    });
  }
};

export const buildPersonalAccessGrants = (input: {
  userIds: string[];
  guildIds: string[];
  sharedByUserId: string;
  existing?: MeetingAccessGrant[];
}): MeetingAccessGrant[] => {
  const sharedAt = new Date().toISOString();
  return [
    ...Array.from(new Set(input.userIds)).map(
      (userId) =>
        input.existing?.find(
          (g) => g.targetType === "user" && g.userId === userId,
        ) ?? {
          targetType: "user" as const,
          userId,
          role: "viewer" as const,
          sharedAt,
          sharedByUserId: input.sharedByUserId,
        },
    ),
    ...Array.from(new Set(input.guildIds)).map(
      (guildId) =>
        input.existing?.find(
          (g) => g.targetType === "guild" && g.guildId === guildId,
        ) ?? {
          targetType: "guild" as const,
          guildId,
          role: "viewer" as const,
          sharedAt,
          sharedByUserId: input.sharedByUserId,
        },
    ),
  ];
};
