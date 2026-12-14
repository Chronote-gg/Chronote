import {
  resolveGuildHistoryAuthority,
  type GuildHistoryAuthorityDecision,
} from "./guildHistoryAuthorityService";

import { isRecordedMeetingAttendee } from "../utils/meetingUserIndex";
import type { MeetingHistory } from "../types/db";
import {
  isExplicitMeetingReader,
  isRestrictedGuildMeeting,
} from "../utils/meetingVisibility";
import {
  isPersonalMeeting,
  resolvePersonalMeetingAccess,
} from "../utils/meetingOwnership";
import {
  ensureUserCanConnectChannel,
  ensureUserCanReadChannelHistory,
} from "./discordPermissionsService";
import {
  ensureUserInGuild,
  type GuildSessionCache,
} from "./guildAccessService";

export type MeetingAccessContext = Map<
  string,
  Promise<GuildHistoryAuthorityDecision>
>;

export type MeetingAccessMissingPermission =
  "voice_connect" | "notes_read_history";

export type MeetingAccessDecision =
  | {
      allowed: true;
      via:
        | "guild_owner"
        | "guild_administrator"
        | "attendee"
        | "meeting_allowlist"
        | "channel_permissions"
        | "owner"
        | "user_share"
        | "guild_share";
    }
  | { allowed: false; missing: MeetingAccessMissingPermission[] }
  | { allowed: null; missing: MeetingAccessMissingPermission[] };

type MeetingAccessRecord = Pick<
  MeetingHistory,
  | "accessGrants"
  | "channelId"
  | "channelId_timestamp"
  | "guildId"
  | "meetingCreatorId"
  | "notesChannelId"
  | "ownerUserId"
  | "ownershipScope"
  | "restrictedUserIds"
  | "participants"
  | "attendees"
  | "textChannelId"
>;

const resolveVoiceChannelId = (meeting: {
  channelId?: string | null;
  channelId_timestamp?: string | null;
}): string | null => {
  const direct = meeting.channelId?.trim();
  if (direct) return direct;
  const key = meeting.channelId_timestamp?.trim();
  if (!key) return null;
  const [channelId] = key.split("#");
  return channelId?.trim() ? channelId.trim() : null;
};

export const resolveSummaryTextChannelId = (meeting: {
  textChannelId?: string | null;
  notesChannelId?: string | null;
}): string | null => {
  const direct = meeting.textChannelId?.trim();
  if (direct) return direct;
  const fallback = meeting.notesChannelId?.trim();
  if (fallback) return fallback;
  return null;
};

type UserMeetingAccessOptions = {
  guildId: string;
  meeting: MeetingAccessRecord;
  userId: string;
  attendeeOverrideEnabled?: boolean;
  sharedGuildIds?: string[];
  accessContext?: MeetingAccessContext;
  guildAuthorityOverrideEnabled?: boolean;
  restrictedMeetingAccessEnabled?: boolean;
};

export async function ensureUserCanAccessMeeting(
  options: UserMeetingAccessOptions,
): Promise<boolean | null> {
  const decision = await checkUserMeetingAccess(options);
  return decision.allowed;
}

export async function resolvePersonalMeetingSharedGuildIds(options: {
  accessToken?: string;
  meeting: Pick<MeetingHistory, "accessGrants" | "guildId" | "ownershipScope">;
  session?: GuildSessionCache;
  userId: string;
}): Promise<string[] | null | undefined> {
  if (!isPersonalMeeting(options.meeting)) return undefined;
  const sharedGuildIds = Array.from(
    new Set(
      (options.meeting.accessGrants ?? [])
        .filter((grant) => grant.targetType === "guild")
        .map((grant) => grant.guildId.trim())
        .filter((guildId) => guildId.length > 0),
    ),
  );
  if (sharedGuildIds.length === 0) return undefined;

  const allowedGuildIds: string[] = [];
  for (const guildId of sharedGuildIds) {
    const allowed = await ensureUserInGuild(options.accessToken, guildId, {
      session: options.session,
      userId: options.userId,
    });
    if (allowed === null) return null;
    if (allowed) allowedGuildIds.push(guildId);
  }
  return allowedGuildIds;
}

function checkSavedMeetingAccess(
  options: UserMeetingAccessOptions,
): MeetingAccessDecision | undefined {
  const { guildId, userId, meeting } = options;
  if (isPersonalMeeting(meeting)) {
    const via = resolvePersonalMeetingAccess(
      meeting,
      userId,
      options.sharedGuildIds,
    );
    return via ? { allowed: true, via } : { allowed: false, missing: [] };
  }
  if (meeting.guildId !== guildId) return { allowed: false, missing: [] };
  if (isRestrictedGuildMeeting(meeting)) {
    return options.restrictedMeetingAccessEnabled !== false &&
      isExplicitMeetingReader(meeting, userId)
      ? { allowed: true, via: "meeting_allowlist" }
      : { allowed: false, missing: [] };
  }
}

export async function checkUserMeetingAccess(
  options: UserMeetingAccessOptions,
): Promise<MeetingAccessDecision> {
  const savedAccess = checkSavedMeetingAccess(options);
  if (savedAccess) return savedAccess;
  const { guildId, userId, meeting } = options;
  const attendeeOverrideEnabled = options.attendeeOverrideEnabled !== false;

  if (attendeeOverrideEnabled && isRecordedMeetingAttendee(meeting, userId)) {
    return { allowed: true, via: "attendee" };
  }

  let authority: GuildHistoryAuthorityDecision = { allowed: false };
  if (options.guildAuthorityOverrideEnabled !== false) {
    const key = JSON.stringify([guildId, userId]);
    let pending = options.accessContext?.get(key);
    if (!pending) {
      pending = resolveGuildHistoryAuthority({ guildId, userId });
      options.accessContext?.set(key, pending);
    }
    authority = await pending;
    if (authority.allowed) return authority;
  }

  const decision = await checkMeetingChannelAccess({
    guildId,
    userId,
    meeting,
  });
  return decision.allowed === false && authority.allowed === null
    ? { ...decision, allowed: null }
    : decision;
}

async function checkMeetingChannelAccess({
  guildId,
  userId,
  meeting,
}: {
  guildId: string;
  userId: string;
  meeting: MeetingAccessRecord;
}): Promise<MeetingAccessDecision> {
  const voiceChannelId = resolveVoiceChannelId(meeting);
  if (!voiceChannelId) {
    return { allowed: false, missing: ["voice_connect"] };
  }

  const canConnect = await ensureUserCanConnectChannel({
    guildId,
    channelId: voiceChannelId,
    userId,
  });
  if (canConnect === null) {
    return { allowed: null, missing: ["voice_connect"] };
  }
  if (!canConnect) {
    return { allowed: false, missing: ["voice_connect"] };
  }

  const textChannelId = resolveSummaryTextChannelId(meeting);
  if (!textChannelId) {
    // Backwards-compatibility for older records that did not store the
    // summary/notes channel id. In that case we can only enforce voice access.
    return { allowed: true, via: "channel_permissions" };
  }

  const canReadHistory = await ensureUserCanReadChannelHistory({
    guildId,
    channelId: textChannelId,
    userId,
  });
  if (canReadHistory === null) {
    return { allowed: null, missing: ["notes_read_history"] };
  }
  if (!canReadHistory) {
    return { allowed: false, missing: ["notes_read_history"] };
  }

  return { allowed: true, via: "channel_permissions" };
}
