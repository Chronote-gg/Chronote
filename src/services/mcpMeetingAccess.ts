import type { MeetingHistory } from "../types/db";
import { isPersonalMeeting } from "../utils/meetingOwnership";
import { resolveGuildReader } from "./guildReaderService";
import { McpMeetingAccessError } from "./mcpMeetingErrors";
import { resolveMcpServerAccess } from "./mcpMeetingServers";
import {
  checkUserMeetingAccess,
  type MeetingAccessContext,
} from "./meetingAccessService";

export type McpMeetingAccessContext = {
  restricted: boolean;
  accessContext: MeetingAccessContext;
  sharedGuildIds?: string[];
};

function requireAccess(allowed: boolean | null) {
  if (allowed === null)
    throw new McpMeetingAccessError(
      "Cannot verify Discord access. Please retry.",
      "rate_limited",
    );
  if (!allowed)
    throw new McpMeetingAccessError("Meeting access required.", "forbidden");
}

export const resolveMcpMeetingAccessContext = async (
  guildId: string,
  userId: string,
  options: { restricted?: boolean } = {},
): Promise<McpMeetingAccessContext> => {
  const accessContext: MeetingAccessContext = new Map();
  const reader = await resolveGuildReader(guildId, userId, accessContext);
  requireAccess(reader && reader.canBrowse);
  return { restricted: !!options.restricted, accessContext };
};

const hasPersonalGuildGrants = (meeting: MeetingHistory) =>
  isPersonalMeeting(meeting) &&
  meeting.accessGrants?.some((grant) => grant.targetType === "guild") === true;

export const ensureMcpMeetingAccess = async (options: {
  guildId: string;
  meeting: MeetingHistory;
  userId: string;
  accessContext?: McpMeetingAccessContext;
  restricted?: boolean;
}) => {
  const { guildId, meeting, userId, accessContext } = options;
  const restricted = options.restricted || accessContext?.restricted;
  if (restricted && isPersonalMeeting(meeting)) requireAccess(false);
  const purpose: "restricted" | "browse" = restricted ? "restricted" : "browse";
  const accessParams = {
    guildId,
    meeting,
    userId,
    accessContext: accessContext?.accessContext,
    purpose,
  } as const;
  let decision = await checkUserMeetingAccess({
    ...accessParams,
    sharedGuildIds: accessContext?.sharedGuildIds,
  });
  if (
    decision.allowed === false &&
    !accessContext?.sharedGuildIds &&
    hasPersonalGuildGrants(meeting)
  ) {
    decision = await checkUserMeetingAccess({
      ...accessParams,
      sharedGuildIds: (
        await resolveMcpServerAccess({ userId }, accessContext?.accessContext)
      ).sharedGuildIds,
    });
  }
  requireAccess(decision.allowed);
};
