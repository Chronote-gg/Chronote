import { TRPCError } from "@trpc/server";
import type { MeetingHistory } from "../types/db";
import { CONFIG_KEYS } from "../config/keys";
import { getSnapshotEnum, resolveConfigSnapshot } from "./unifiedConfigService";
import { ensureUserCanManageChannel } from "./discordPermissionsService";
import type { MeetingShareVisibilityInput } from "./meetingShareService";

export type MeetingSharePolicy = "off" | "server" | "public";

export const resolveMeetingSharePolicy = async (guildId: string) => {
  const snapshot = await resolveConfigSnapshot({ guildId });
  const meetingSharingPolicy =
    getSnapshotEnum(snapshot, CONFIG_KEYS.meetings.sharingPolicy, [
      "off",
      "server",
      "public",
    ]) ?? "server";
  return { meetingSharingPolicy };
};

export const ensureSharingAllowed = (
  policy: MeetingSharePolicy,
  visibility: MeetingShareVisibilityInput,
) => {
  if (visibility === "private") return;
  if (policy === "off") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Sharing is disabled for this server",
    });
  }
  if (visibility === "public" && policy !== "public") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Public sharing is disabled for this server",
    });
  }
};

export const resolveMeetingChannelId = (history: {
  channelId?: string;
  channelId_timestamp: string;
}) => history.channelId ?? history.channelId_timestamp.split("#")[0] ?? "";

export const ensureUserCanShareMeeting = async (options: {
  guildId: string;
  meeting: MeetingHistory;
  userId: string;
  manageGuild: boolean | null;
}) => {
  const { manageGuild } = options;
  if (manageGuild === null) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Discord rate limited. Please retry.",
    });
  }
  if (manageGuild === true) {
    return;
  }

  if (!options.meeting.meetingCreatorId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Manage Server permission required for this meeting",
    });
  }

  if (options.meeting.meetingCreatorId === options.userId) {
    return;
  }

  if (options.meeting.isAutoRecording) {
    const channelId = resolveMeetingChannelId(options.meeting);
    const allowed = await ensureUserCanManageChannel({
      guildId: options.guildId,
      channelId,
      userId: options.userId,
    });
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
    return;
  }

  throw new TRPCError({
    code: "FORBIDDEN",
    message: "Only the meeting starter can share this meeting",
  });
};
