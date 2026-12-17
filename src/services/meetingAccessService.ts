import { auditMeetingAccess } from "./meetingAccessAudit";
import {
  resolveGuildReader,
  type GuildReader,
  type MeetingAccessContext,
} from "./guildReaderService";
import { audienceMatches } from "./serverAccessPolicy";
export type { MeetingAccessContext } from "./guildReaderService";

import { isRecordedMeetingAttendee } from "../utils/meetingUserIndex";
import type { MeetingHistory } from "../types/db";
import {
  isExplicitMeetingReader,
  hasMeetingRole,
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

export type MeetingAccessMissingPermission =
  "voice_connect" | "notes_read_history";

export type MeetingAccessDecision =
  | {
      allowed: true;
      scope?: "server" | "meeting";
      via: ServerReadReason | "owner" | "user_share" | "guild_share";
    }
  | { allowed: false; missing: MeetingAccessMissingPermission[] }
  | { allowed: null; missing: MeetingAccessMissingPermission[] };

type MeetingAccessRecord = Pick<
  MeetingHistory,
  | "accessVersion"
  | "accessGrants"
  | "channelId"
  | "channelId_timestamp"
  | "guildId"
  | "meetingCreatorId"
  | "notesChannelId"
  | "ownerUserId"
  | "ownershipScope"
  | "restrictedUserIds"
  | "readerRoleIds"
  | "additionalReaderIds"
  | "participants"
  | "attendees"
  | "textChannelId"
>;

export const resolveVoiceChannelId = (meeting: {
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
  purpose: "browse" | "direct" | "restricted";
  sharedGuildIds?: string[];
  accessContext?: MeetingAccessContext;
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

export type ServerReadReason =
  | "guild_owner"
  | "guild_administrator"
  | "meeting_allowlist"
  | "meeting_role"
  | "attendee"
  | "voice_channel_role"
  | "channel_permissions";

type Assessment = {
  policyRevision?: number;
  channelRevision?: number;
  roleId?: string;
  verified: boolean;
  reasons: ServerReadReason[];
  missing: MeetingAccessMissingPermission[];
  scope: "server" | "meeting";
};

const noReasons = (verified: boolean): Assessment => ({
  verified,
  reasons: [],
  missing: [],
  scope: "server",
});

function includeExplicitReasons(
  meeting: MeetingAccessRecord,
  userId: string,
  reader: GuildReader,
  result: Assessment,
) {
  const { reasons } = result;
  const { member } = reader;
  if (member.authority) reasons.push(member.authority);
  if (isExplicitMeetingReader(meeting, userId))
    reasons.push("meeting_allowlist");
  if (hasMeetingRole(meeting, member.roleIds)) reasons.push("meeting_role");
  if (reasons[0] === "meeting_role")
    result.roleId = meeting.readerRoleIds?.find((id) =>
      member.roleIds.includes(id),
    );
}

async function voiceChannelGrant(
  reader: GuildReader,
  result: Assessment,
  channelId: string,
): Promise<boolean | null> {
  if (!reader.member.roleIds.length) return false;
  const grant = await reader.voiceReaders(channelId);
  if (!grant) return null;
  result.channelRevision = grant.revision;
  const role = grant.roleIds.find((id) => reader.member.roleIds.includes(id));
  if (!role) return false;
  const channels = await reader.channels();
  const active =
    channels?.some(
      (c) => c.id === channelId && (c.type === 2 || c.type === 13),
    ) ?? null;
  if (active) result.roleId = role;
  return active;
}

async function includeChannelAccess(
  options: UserMeetingAccessOptions,
  reader: GuildReader,
  result: Assessment,
) {
  const { guildId, userId, meeting } = options;
  const channels = await reader.channels();
  if (!channels) {
    result.verified = false;
    return;
  }
  const permissions = {
    guildId,
    userId,
    snapshot: {
      channels,
      roles: reader.member.roles,
      roleIds: reader.member.roleIds,
    },
  };
  const voice = resolveVoiceChannelId(meeting);
  const canJoin = voice
    ? await ensureUserCanConnectChannel({ ...permissions, channelId: voice })
    : false;
  if (!canJoin) {
    result.verified &&= canJoin !== null;
    result.missing.push("voice_connect");
    return;
  }
  const notes = resolveSummaryTextChannelId(meeting);
  const canRead = notes
    ? await ensureUserCanReadChannelHistory({
        ...permissions,
        channelId: notes,
      })
    : false;
  if (!canRead) {
    result.verified &&= canRead !== null;
    result.missing.push("notes_read_history");
    return;
  }
  const rule = reader.policy.channelAccess;
  if (rule.mode === "roles")
    result.roleId = rule.roleIds.find((id) =>
      reader.member.roleIds.includes(id),
    );
  result.reasons.push("channel_permissions");
}

async function inheritedAccess(
  options: UserMeetingAccessOptions,
  reader: GuildReader,
  result: Assessment,
  restricted: boolean,
  preview: boolean,
) {
  const { meeting, userId } = options;
  if (
    !restricted &&
    reader.policy.attendees &&
    isRecordedMeetingAttendee(meeting, userId)
  ) {
    result.reasons.push("attendee");
    if (!preview) return;
  }
  const voice = resolveVoiceChannelId(meeting);
  if (!restricted && voice) {
    const granted = await voiceChannelGrant(reader, result, voice);
    if (granted === null) result.verified = false;
    if (granted) result.reasons.push("voice_channel_role");
    if (granted && !preview) return;
  }
  if (audienceMatches(reader.policy.channelAccess, reader.member.roleIds))
    await includeChannelAccess(options, reader, result);
}

async function assessServerMeeting(
  options: UserMeetingAccessOptions,
  preview: boolean,
): Promise<Assessment> {
  const { guildId, userId, meeting, accessContext } = options;
  if (meeting.guildId !== guildId) return noReasons(true);
  const reader = await resolveGuildReader(guildId, userId, accessContext);
  if (!reader) return noReasons(reader !== null);
  const restricted = options.purpose === "restricted" || reader.member.bot;
  const result = noReasons(true);
  result.policyRevision = reader.policy.revision;
  if (
    restricted &&
    !audienceMatches(reader.policy.portal, reader.member.roleIds)
  )
    return result;
  if (!reader.canBrowse) {
    if (options.purpose !== "direct" || restricted) return result;
    result.scope = "meeting";
  }
  if (!restricted) includeExplicitReasons(meeting, userId, reader, result);
  if (!reader.canBrowse || isRestrictedGuildMeeting(meeting)) return result;
  if (!preview && result.reasons.length) return result;
  await inheritedAccess(options, reader, result, restricted, preview);
  return result;
}

export async function previewMeetingAccess(
  options: Omit<UserMeetingAccessOptions, "purpose">,
) {
  return assessServerMeeting({ ...options, purpose: "direct" }, true);
}

export async function checkUserMeetingAccess(
  options: UserMeetingAccessOptions,
): Promise<MeetingAccessDecision> {
  if (isPersonalMeeting(options.meeting)) {
    const via = resolvePersonalMeetingAccess(
      options.meeting,
      options.userId,
      options.sharedGuildIds,
    );
    return via ? { allowed: true, via } : { allowed: false, missing: [] };
  }
  const assessment = await assessServerMeeting(options, false);
  const {
    reasons,
    verified,
    missing,
    scope,
    policyRevision,
    channelRevision,
    roleId,
  } = assessment;
  const via = reasons[0];
  if (via || options.purpose === "direct" || !options.accessContext)
    auditMeetingAccess({
      action: "read_check",
      actor: options.userId,
      guildId: options.guildId,
      resource: options.meeting.channelId_timestamp,
      version: options.meeting.accessVersion ?? 0,
      via,
      outcome: via ? "allow" : verified ? "deny" : "unknown",
      policyRevision,
      channelRevision,
      roleId,
    });
  if (via) return { allowed: true, via, scope };
  return { allowed: verified ? false : null, missing };
}
