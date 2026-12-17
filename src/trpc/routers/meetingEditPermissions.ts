import { TRPCError } from "@trpc/server";
import { ensureUserCanManageChannel } from "../../services/discordPermissionsService";
import type { GuildSessionCache } from "../../services/guildAccessService";
import { getMeetingHistoryService } from "../../services/meetingHistoryService";
import {
  checkUserMeetingAccess,
  resolvePersonalMeetingSharedGuildIds,
  type MeetingAccessMissingPermission,
} from "../../services/meetingAccessService";
import type { MeetingHistory } from "../../types/db";
import { resolveMeetingOwnerUserId } from "../../utils/meetingOwnership";

export const portalMeetingEditTarget = (
  input: { serverId: string; meetingId: string },
  history: Pick<MeetingHistory, "accessVersion">,
  userId: string,
) => ({
  key: { guildId: input.serverId, channelId_timestamp: input.meetingId },
  actor: { editedBy: userId },
  expectedAccess: { version: history.accessVersion },
});

export const parseChannelIdTimestamp = (channelIdTimestamp: string) => {
  const hashIndex = channelIdTimestamp.indexOf("#");
  if (hashIndex <= 0 || hashIndex >= channelIdTimestamp.length - 1) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Invalid meeting id.",
    });
  }

  return {
    channelId: channelIdTimestamp.slice(0, hashIndex),
    timestamp: channelIdTimestamp.slice(hashIndex + 1),
  };
};

export const getMeetingOrThrow = async (
  guildId: string,
  channelIdTimestamp: string,
): Promise<MeetingHistory> => {
  const history = await getMeetingHistoryService(guildId, channelIdTimestamp);
  if (!history) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found" });
  }
  return history;
};

export async function assertPortalMeetingAccessVersion(
  meeting: MeetingHistory,
) {
  const current = await getMeetingOrThrow(
    meeting.guildId,
    meeting.channelId_timestamp,
  );
  if (current.accessVersion !== meeting.accessVersion)
    throw new TRPCError({
      code: "CONFLICT",
      message: "Meeting access changed. Refresh and retry.",
    });
}

const formatMeetingAccessErrorMessage = (options: {
  missing: MeetingAccessMissingPermission[];
}) => {
  const reasons: string[] = [];
  if (options.missing.includes("voice_connect")) {
    reasons.push(
      "You need permission to join the meeting voice channel (View Channel + Connect).",
    );
  }
  if (options.missing.includes("notes_read_history")) {
    reasons.push(
      "You need permission to read message history in the notes channel (View Channel + Read Message History).",
    );
  }

  const detail = reasons.length ? ` ${reasons.join(" ")}` : "";
  return "Meeting access required." + detail;
};

export const ensurePortalUserCanAccessMeeting = async (options: {
  accessToken?: string;
  guildId: string;
  meeting: MeetingHistory;
  session?: GuildSessionCache;
  userId: string;
  purpose?: "direct" | "browse";
}) => {
  const sharedGuildIds = await resolvePersonalMeetingSharedGuildIds({
    accessToken: options.accessToken,
    meeting: options.meeting,
    session: options.session,
    userId: options.userId,
  });
  if (sharedGuildIds === null) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Discord rate limited. Please retry.",
    });
  }
  const decision = await checkUserMeetingAccess({
    purpose: options.purpose ?? "browse",
    guildId: options.guildId,
    meeting: options.meeting,
    userId: options.userId,
    sharedGuildIds,
  });
  if (decision.allowed === null) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Discord rate limited. Please retry.",
    });
  }
  if (!decision.allowed) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: formatMeetingAccessErrorMessage({
        missing: decision.missing,
      }),
    });
  }
  return decision;
};

export const ensurePortalUserCanManageMeetingChannel = async (options: {
  guildId: string;
  channelId: string;
  userId: string;
}) => {
  const allowed = await ensureUserCanManageChannel(options);
  if (allowed === null) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Discord rate limited. Please retry.",
    });
  }
  if (!allowed) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Manage channel permission required",
    });
  }
};

export const ensurePortalUserCanEditMeetingNotes = async (params: {
  accessToken?: string;
  guildId: string;
  meeting: MeetingHistory;
  channelId: string;
  session?: GuildSessionCache;
  userId: string;
  forbiddenMessage: string;
}) => {
  await ensurePortalUserCanAccessMeeting({
    accessToken: params.accessToken,
    guildId: params.guildId,
    meeting: params.meeting,
    session: params.session,
    userId: params.userId,
  });

  const isMeetingOwner =
    resolveMeetingOwnerUserId(params.meeting) === params.userId;
  if (isMeetingOwner) {
    return;
  }

  if (params.meeting.isAutoRecording) {
    await ensurePortalUserCanManageMeetingChannel({
      guildId: params.guildId,
      channelId: params.channelId,
      userId: params.userId,
    });
    return;
  }

  throw new TRPCError({
    code: "FORBIDDEN",
    message: params.forbiddenMessage,
  });
};
