import type { MeetingHistory } from "../types/db";
import {
  MeetingSearchError,
  type MeetingSearchPrincipal,
} from "../types/meetingSearch";
import { isPersonalMeeting } from "../utils/meetingOwnership";
import { canAskInServer } from "./askAccessService";
import {
  ensureMcpMeetingAccess,
  type McpMeetingAccessContext,
} from "./mcpMeetingAccess";
import { McpMeetingAccessError } from "./mcpMeetingErrors";

function matchesPrincipalScope(
  principal: MeetingSearchPrincipal,
  meeting: MeetingHistory,
) {
  const personal = isPersonalMeeting(meeting);
  if (principal.scope?.kind === "personal") return personal;
  if (principal.scope?.kind === "all") {
    return personal || principal.serverIds.includes(meeting.guildId);
  }
  return (
    principal.serverIds.includes(meeting.guildId) &&
    (principal.scope?.kind !== "guild" ||
      (!personal && principal.scope.serverId === meeting.guildId))
  );
}
function matchesTokenRestriction(
  principal: MeetingSearchPrincipal,
  meeting: MeetingHistory,
) {
  const restriction = principal.restriction;
  if (!restriction) return true;
  const voiceChannelId =
    meeting.channelId?.trim() || meeting.channelId_timestamp.split("#")[0];
  return (
    !isPersonalMeeting(meeting) &&
    restriction.guildId === meeting.guildId &&
    (!restriction.channelIds || restriction.channelIds.includes(voiceChannelId))
  );
}
export function accessForPass(
  principal: MeetingSearchPrincipal,
): McpMeetingAccessContext {
  return {
    restricted: Boolean(principal.restriction),
    accessContext: new Map(),
  };
}

export async function ensureSearchAccess(
  principal: MeetingSearchPrincipal,
  meeting: MeetingHistory,
  accessContext?: McpMeetingAccessContext,
) {
  const accountAsk = principal.forAsk && principal.scope?.kind === "all";
  if (
    (accountAsk && meeting.archivedAt) ||
    !matchesTokenRestriction(principal, meeting) ||
    !matchesPrincipalScope(principal, meeting)
  )
    throw new MeetingSearchError("not_available", "Meeting is unavailable.");
  const reader = accessContext ?? accessForPass(principal);
  if (
    accountAsk &&
    !isPersonalMeeting(meeting) &&
    !(await canAskInServer(
      principal.userId,
      meeting.guildId,
      reader.accessContext,
    ))
  )
    throw new MeetingSearchError("not_available", "Meeting is unavailable.");
  try {
    await ensureMcpMeetingAccess({
      guildId: meeting.guildId,
      userId: principal.userId,
      meeting,
      restricted: Boolean(principal.restriction),
      accessContext: reader,
    });
  } catch (error) {
    if (
      error instanceof McpMeetingAccessError &&
      ["forbidden", "not_found"].includes(error.code)
    )
      throw new MeetingSearchError("not_available", "Meeting is unavailable.");
    throw error;
  }
}
