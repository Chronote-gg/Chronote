import { mapWithConcurrency } from "../utils/mapWithConcurrency";
import { auditMeetingAccess } from "./meetingAccessAudit";
import { getMeetingHistoryRepository } from "../repositories/meetingHistoryRepository";
import { getMeetingUserIndexRepository } from "../repositories/meetingUserIndexRepository";
import type { MeetingHistory } from "../types/db";
import type { McpTokenRestriction } from "../types/mcpOAuth";
import type { MeetingBrowseFilters } from "../types/meetingBrowse";
import { MEETING_STATUS } from "../types/meetingLifecycle";
import type { Participant } from "../types/participants";
import type { TranscriptPayload } from "../types/transcript";
import {
  projectMeetingCapture,
  resolveCaptureStatus,
} from "../utils/meetingCaptureNotice";
import {
  isPersonalMeeting,
  PERSONAL_MEETING_CHANNEL_NAME,
  PERSONAL_MEETING_SERVER_NAME,
} from "../utils/meetingOwnership";
import {
  buildGuildShareIndexPrincipal,
  isMeetingIndexedForUser,
  isRecordedMeetingAttendee,
} from "../utils/meetingUserIndex";
import { buildPortalMeetingUrl } from "../utils/portalLinks";
import { config } from "./configService";
import { listGuildChannelsCached } from "./discordCacheService";
import { isDiscordApiError } from "./discordService";
import {
  ensureMcpMeetingAccess,
  resolveMcpMeetingAccessContext,
  type McpMeetingAccessContext,
} from "./mcpMeetingAccess";
import {
  MIN_TIMESTAMP_ISO,
  prepareMcpMeetingBrowse,
  type ListMcpMyMeetingsInput,
  type ResolvedMyMeetingsFilters,
} from "./mcpMeetingBrowseRequest";
import { McpMeetingAccessError } from "./mcpMeetingErrors";
import {
  resolveMeetingArtifactAccess,
  resolveServerMeetingArtifactAccess,
  type MeetingArtifactAccess,
} from "./meetingArtifactAccessService";
import { collectMeetingBrowsePage } from "./meetingBrowseCollector";
import {
  encodeMeetingBrowseCursor,
  type MeetingBrowseLookup,
  type MeetingBrowseCursorPayload,
} from "./meetingBrowseCursor";
import {
  getMeetingHistoryService,
  listMeetingsForGuildInRangeService,
  listRecentMeetingsForGuildService,
} from "./meetingHistoryService";
import {
  buildMeetingMentionReplacer,
  createMeetingMentionReplacer,
  resolveGuildRoleNames,
} from "./meetingMentionService";
import { fetchJsonFromS3 } from "./storageService";

export type {
  ListMcpMyMeetingsInput,
  McpMyMeetingsMode,
  McpMyMeetingsRange,
} from "./mcpMeetingBrowseRequest";
export { McpMeetingAccessError } from "./mcpMeetingErrors";
export {
  listMcpServersForToken,
  listMcpServersForUser,
} from "./mcpMeetingServers";

const MAX_TIMESTAMP_ISO = "9999-12-31T23:59:59.999Z";
const DEFAULT_MEETING_LIMIT = 25;
const MAX_MEETING_LIMIT = 100;
const MCP_MEETING_SCAN_LIMIT_MULTIPLIER = 5;
const MCP_CHANNEL_MAP_BATCH_SIZE = 5;
export const DEFAULT_MCP_TRANSCRIPT_MAX_CHARS = 20_000;
export const MAX_MCP_TRANSCRIPT_MAX_CHARS = 100_000;
const MCP_MEETING_ID_FORMAT_ERROR =
  "Use the meeting `id` returned by list tools in `channelId#ISO-timestamp` form.";

type ListMcpMeetingsInput = {
  userId: string;
  guildId: string;
  limit?: number;
  channelId?: string;
  startDate?: string;
  endDate?: string;
  tags?: string[];
  includeArchived?: boolean;
  restriction?: McpTokenRestriction;
};

type MeetingListFilters = {
  channelId?: string;
  tags?: string[];
  archivedOnly?: boolean;
  includeArchived?: boolean;
  /**
   * Bounds carried by a service account token. Unlike `channelId` these are
   * hard limits rather than caller-chosen filters, so they apply on every read
   * path a restricted token can reach.
   */
  restriction?: McpTokenRestriction;
};

const parseChannelIdTimestamp = (channelIdTimestamp: string) => {
  const hashIndex = channelIdTimestamp.indexOf("#");
  if (hashIndex <= 0 || hashIndex >= channelIdTimestamp.length - 1) {
    throw new McpMeetingAccessError(MCP_MEETING_ID_FORMAT_ERROR, "bad_request");
  }
  return {
    channelId: channelIdTimestamp.slice(0, hashIndex),
    timestamp: channelIdTimestamp.slice(hashIndex + 1),
  };
};

const resolveMeetingLookupId = (id: string) => {
  const { timestamp } = parseChannelIdTimestamp(id);
  const parsedTimestamp = new Date(timestamp);
  if (
    Number.isNaN(parsedTimestamp.getTime()) ||
    parsedTimestamp.toISOString() !== timestamp
  ) {
    throw new McpMeetingAccessError(MCP_MEETING_ID_FORMAT_ERROR, "bad_request");
  }
  return id;
};

type TranscriptWindow = {
  offset: number;
  maxChars: number;
};

const normalizeTranscriptWindow = (input?: {
  offset?: number;
  maxChars?: number;
}): TranscriptWindow => ({
  offset: Math.max(0, Math.trunc(input?.offset ?? 0)),
  maxChars: Math.min(
    MAX_MCP_TRANSCRIPT_MAX_CHARS,
    Math.max(
      1,
      Math.trunc(input?.maxChars ?? DEFAULT_MCP_TRANSCRIPT_MAX_CHARS),
    ),
  ),
});

const resolveParticipantLabel = (participant: Participant) =>
  participant.serverNickname ||
  participant.displayName ||
  participant.username ||
  participant.tag ||
  "Unknown";

const resolveMeetingAttendees = (history: MeetingHistory) => {
  if (history.participants?.length) {
    return history.participants.map(resolveParticipantLabel);
  }
  return history.attendees ?? [];
};

const resolveMeetingChannelId = (meeting: MeetingHistory) =>
  meeting.channelId ??
  parseChannelIdTimestamp(meeting.channelId_timestamp).channelId;

const resolveMeetingDuration = (meeting: MeetingHistory) => {
  if (
    meeting.status === MEETING_STATUS.IN_PROGRESS ||
    meeting.status === MEETING_STATUS.PROCESSING ||
    (meeting.status == null && meeting.duration === 0)
  ) {
    return Math.max(
      0,
      Math.floor((Date.now() - Date.parse(meeting.timestamp)) / 1000),
    );
  }
  return meeting.duration;
};

export const resolveChannelMap = async (guildId: string) => {
  try {
    const channels = await listGuildChannelsCached(guildId);
    return new Map(channels.map((channel) => [channel.id, channel.name]));
  } catch (error) {
    if (isDiscordApiError(error) && error.status === 429) {
      throw new McpMeetingAccessError(
        "Discord rate limited. Please retry.",
        "rate_limited",
      );
    }
    console.warn("Unable to resolve MCP meeting channels", { guildId, error });
    return new Map<string, string>();
  }
};

const summarizeMeeting = (
  meeting: MeetingHistory,
  channelMap: Map<string, string>,
  artifactAccess: MeetingArtifactAccess,
  resolveMentions: (text: string) => string = (text) => text,
) => {
  const channelId = resolveMeetingChannelId(meeting);
  const personalMeeting = isPersonalMeeting(meeting);
  return {
    id: meeting.channelId_timestamp,
    meetingId: meeting.meetingId,
    ownershipScope: personalMeeting ? "personal" : "guild",
    ownerUserId: meeting.ownerUserId,
    ...projectMeetingCapture(meeting),
    status: resolveCaptureStatus(meeting),
    ...(meeting.processing ? { processing: meeting.processing } : {}),
    channelId,
    channelName: personalMeeting
      ? PERSONAL_MEETING_CHANNEL_NAME
      : (channelMap.get(channelId) ?? channelId),
    timestamp: meeting.timestamp,
    duration: resolveMeetingDuration(meeting),
    tags: meeting.tags ?? [],
    meetingName: meeting.meetingName,
    summarySentence: meeting.summarySentence
      ? resolveMentions(meeting.summarySentence)
      : meeting.summarySentence,
    summaryLabel: meeting.summaryLabel,
    notesAvailable: Boolean(meeting.notes),
    transcriptAvailable:
      artifactAccess.transcriptAccessEnabled &&
      Boolean(meeting.transcriptS3Key),
    audioAvailable:
      artifactAccess.audioAccessEnabled && Boolean(meeting.audioS3Key),
    archivedAt: meeting.archivedAt,
    portalUrl: buildPortalMeetingUrl({
      baseUrl: config.frontend.siteUrl,
      guildId: meeting.guildId,
      meetingId: meeting.channelId_timestamp,
    }),
  };
};

const isMeetingChannelAllowed = (
  meeting: MeetingHistory,
  allowedChannelIds?: string[],
) =>
  !allowedChannelIds ||
  allowedChannelIds.includes(resolveMeetingChannelId(meeting));

const assertMeetingChannelAllowed = (
  meeting: MeetingHistory,
  allowedChannelIds?: string[],
) => {
  if (isMeetingChannelAllowed(meeting, allowedChannelIds)) return;
  throw new McpMeetingAccessError("Meeting access required.", "forbidden");
};

const meetingMatchesListFilters = (
  meeting: MeetingHistory,
  input: MeetingListFilters,
  requestedTags: Set<string>,
) => {
  if (meeting.status === MEETING_STATUS.CANCELLED) return false;
  if (input.archivedOnly && !meeting.archivedAt) return false;
  if (!input.archivedOnly && !input.includeArchived && meeting.archivedAt) {
    return false;
  }
  if (!isMeetingChannelAllowed(meeting, input.restriction?.channelIds))
    return false;
  if (input.channelId && resolveMeetingChannelId(meeting) !== input.channelId) {
    return false;
  }
  if (requestedTags.size === 0) return true;
  const meetingTags = new Set(
    (meeting.tags ?? []).map((tag) => tag.toLowerCase()),
  );
  return Array.from(requestedTags).every((tag) => meetingTags.has(tag));
};

const normalizeMcpMeetingLimit = (limit?: number) =>
  Math.max(0, Math.min(limit ?? DEFAULT_MEETING_LIMIT, MAX_MEETING_LIMIT));

function recordResponses(
  actor: string,
  meetings: MeetingHistory[],
  action: "result" | "detail" | "transcript",
) {
  for (const meeting of meetings) {
    if (!isPersonalMeeting(meeting))
      auditMeetingAccess({
        action,
        actor,
        guildId: meeting.guildId,
        resource: meeting.channelId_timestamp,
        version: meeting.accessVersion ?? 0,
        outcome: "allow",
      });
  }
}

const collectAccessibleMeetings = async (
  meetings: MeetingHistory[],
  input: ListMcpMeetingsInput,
  limit: number,
  accessContext: McpMeetingAccessContext,
) => {
  const allowedMeetings: MeetingHistory[] = [];
  for (const meeting of meetings) {
    try {
      await ensureMcpMeetingAccess({
        guildId: input.guildId,
        meeting,
        userId: input.userId,
        accessContext,
        restricted: Boolean(input.restriction),
      });
      allowedMeetings.push(meeting);
      if (allowedMeetings.length >= limit) break;
    } catch (error) {
      if (
        error instanceof McpMeetingAccessError &&
        error.code === "forbidden"
      ) {
        continue;
      }
      throw error;
    }
  }
  return allowedMeetings;
};

export async function listMcpMeetings(input: ListMcpMeetingsInput) {
  const limit = normalizeMcpMeetingLimit(input.limit);
  if (
    limit === 0 ||
    (input.restriction && input.restriction.guildId !== input.guildId)
  )
    return { meetings: [] };

  let accessContext: McpMeetingAccessContext;
  try {
    accessContext = await resolveMcpMeetingAccessContext(
      input.guildId,
      input.userId,
      { restricted: Boolean(input.restriction) },
    );
  } catch (error) {
    if (error instanceof McpMeetingAccessError && error.code === "forbidden") {
      return { meetings: [] };
    }
    throw error;
  }
  const scanLimit = limit * MCP_MEETING_SCAN_LIMIT_MULTIPLIER;
  const hasRange = input.startDate || input.endDate;
  const meetings = hasRange
    ? await listMeetingsForGuildInRangeService(
        input.guildId,
        input.startDate ?? MIN_TIMESTAMP_ISO,
        input.endDate ?? MAX_TIMESTAMP_ISO,
        scanLimit,
        true,
      )
    : await listRecentMeetingsForGuildService(input.guildId, scanLimit, {
        includeArchived: input.includeArchived,
        confirmCurrent: true,
      });
  const requestedTags = new Set(
    (input.tags ?? []).map((tag) => tag.toLowerCase()),
  );
  const filtered = meetings.filter((meeting) =>
    meetingMatchesListFilters(meeting, input, requestedTags),
  );
  const allowedMeetings = await collectAccessibleMeetings(
    filtered,
    input,
    limit,
    accessContext,
  );
  const channelMap = await resolveChannelMap(input.guildId);
  const roleNamesByGuildId = new Map([
    [input.guildId, await resolveGuildRoleNames(input.guildId)],
  ]);
  const artifactAccess = await resolveServerMeetingArtifactAccess(
    input.guildId,
  );
  recordResponses(input.userId, allowedMeetings, "result");
  return {
    meetings: allowedMeetings.map((meeting) =>
      summarizeMeeting(
        meeting,
        channelMap,
        artifactAccess,
        buildMeetingMentionReplacer(meeting, roleNamesByGuildId).toText,
      ),
    ),
  };
}

const summarizeUserMeetings = async (
  meetings: MeetingHistory[],
  serverMap: Map<string, { id: string; name: string; icon?: string | null }>,
) => {
  const guildIds = Array.from(
    new Set(
      meetings
        .filter((meeting) => !isPersonalMeeting(meeting))
        .map((meeting) => meeting.guildId),
    ),
  );
  const roleMentions = new Set(
    meetings
      .filter((meeting) => meeting.summarySentence?.includes("<@&"))
      .map((meeting) => meeting.guildId),
  );
  const guildEntries = await mapWithConcurrency(
    guildIds,
    MCP_CHANNEL_MAP_BATCH_SIZE,
    async (guildId) => {
      const [channelMap, roleNames, artifactAccess] = await Promise.all([
        resolveChannelMap(guildId),
        roleMentions.has(guildId) ? resolveGuildRoleNames(guildId) : undefined,
        resolveServerMeetingArtifactAccess(guildId),
      ]);
      return { guildId, channelMap, roleNames, artifactAccess };
    },
  );
  const channelMaps = new Map<string, Map<string, string>>();
  const roleNamesByGuildId = new Map<string, Map<string, string>>();
  const artifactAccessByGuildId = new Map<string, MeetingArtifactAccess>();
  guildEntries.forEach((entry) => {
    channelMaps.set(entry.guildId, entry.channelMap);
    if (entry.roleNames) roleNamesByGuildId.set(entry.guildId, entry.roleNames);
    artifactAccessByGuildId.set(entry.guildId, entry.artifactAccess);
  });

  return meetings.map((meeting) => {
    const server = serverMap.get(meeting.guildId);
    return {
      ...summarizeMeeting(
        meeting,
        channelMaps.get(meeting.guildId) ?? new Map<string, string>(),
        isPersonalMeeting(meeting)
          ? { transcriptAccessEnabled: true, audioAccessEnabled: true }
          : (artifactAccessByGuildId.get(meeting.guildId) ?? {
              transcriptAccessEnabled: false,
              audioAccessEnabled: false,
            }),
        buildMeetingMentionReplacer(meeting, roleNamesByGuildId).toText,
      ),
      serverId: meeting.guildId,
      serverName: isPersonalMeeting(meeting)
        ? PERSONAL_MEETING_SERVER_NAME
        : (server?.name ?? "Previous server"),
      serverIcon: server?.icon ?? null,
    };
  });
};

type BrowseAuthorization = {
  input: ListMcpMyMeetingsInput;
  browse: MeetingBrowseFilters;
  filters: ResolvedMyMeetingsFilters;
  state: MeetingBrowseCursorPayload;
  sharedGuildIds: string[];
  accessContext: McpMeetingAccessContext["accessContext"];
};
function matchesBrowseScope(
  meeting: MeetingHistory,
  input: ListMcpMyMeetingsInput,
  browse: MeetingBrowseFilters,
  filters: ResolvedMyMeetingsFilters,
) {
  const personal = isPersonalMeeting(meeting);
  if (
    input.restriction &&
    (meeting.guildId !== input.restriction.guildId || personal)
  )
    return false;
  if (filters.serverIds?.length && !filters.serverIds.includes(meeting.guildId))
    return false;
  if (
    !personal &&
    input.eligibleGuildIds &&
    !input.eligibleGuildIds.includes(meeting.guildId)
  )
    return false;
  if (browse.scope.kind === "personal" && !personal) return false;
  if (
    browse.scope.kind === "guild" &&
    (personal || meeting.guildId !== browse.scope.serverId)
  )
    return false;
  return true;
}
function matchesBrowseRequest(
  meeting: MeetingHistory,
  input: ListMcpMyMeetingsInput,
  browse: MeetingBrowseFilters,
  filters: ResolvedMyMeetingsFilters,
  requestedTags: Set<string>,
) {
  if (!matchesBrowseScope(meeting, input, browse, filters)) return false;
  if (browse.attendedOnly && !isRecordedMeetingAttendee(meeting, input.userId))
    return false;
  if (
    !input.browse &&
    filters.mode === "attended" &&
    !(isPersonalMeeting(meeting)
      ? isMeetingIndexedForUser(meeting, input.userId)
      : isRecordedMeetingAttendee(meeting, input.userId))
  )
    return false;
  if (
    !meetingMatchesListFilters(
      meeting,
      {
        ...filters,
        restriction: input.restriction,
        channelId: browse.channelId,
      },
      requestedTags,
    )
  )
    return false;
  return true;
}
function createBrowseAuthorizer({
  input,
  browse,
  filters,
  state,
  sharedGuildIds,
  accessContext,
}: BrowseAuthorization) {
  const requestedTags = new Set(
    (filters.tags ?? []).map((tag) => tag.toLowerCase()),
  );
  const context: McpMeetingAccessContext = {
    accessContext,
    restricted: Boolean(input.restriction),
    sharedGuildIds,
  };
  return async (key: MeetingBrowseLookup) => {
    if (browse.scope.kind === "guild" && key.guildId !== browse.scope.serverId)
      return;
    const meeting = await getMeetingHistoryRepository().get(
      key.guildId,
      key.channelId_timestamp,
    );
    if (
      !meeting ||
      meeting.timestamp !== key.timestamp ||
      meeting.timestamp < state.startTimestamp ||
      meeting.timestamp > state.endTimestamp
    )
      return;
    if (!matchesBrowseRequest(meeting, input, browse, filters, requestedTags))
      return;
    try {
      await ensureMcpMeetingAccess({
        guildId: meeting.guildId,
        meeting,
        userId: input.userId,
        accessContext: context,
        restricted: Boolean(input.restriction),
      });
      return meeting;
    } catch (error) {
      if (error instanceof McpMeetingAccessError && error.code === "forbidden")
        return;
      throw error;
    }
  };
}

export async function listMcpMyMeetings(input: ListMcpMyMeetingsInput) {
  if (
    input.browse &&
    (input.mode !== "accessible" || input.serverIds?.length)
  ) {
    throw new McpMeetingAccessError(
      "Browse requires accessible mode and uses scope instead of serverIds.",
      "bad_request",
    );
  }
  const limit = normalizeMcpMeetingLimit(input.limit);
  if (limit === 0)
    return {
      meetings: [],
      hasMore: false,
      nextCursor: null,
      discoveryComplete: true,
    };
  const prepared = await prepareMcpMeetingBrowse(input, limit);
  const { filters, state, allServers } = prepared;
  const result = await collectMeetingBrowsePage({
    state,
    limit,
    read: async (source, options) => {
      if (source.kind === "guild")
        return getMeetingHistoryRepository().listByGuildTimestampPage(
          source.id,
          options,
        );
      return getMeetingUserIndexRepository().listByPrincipalTimestampPage(
        source.kind === "user"
          ? source.id
          : buildGuildShareIndexPrincipal(source.id),
        options,
      );
    },
    authorize: createBrowseAuthorizer(prepared),
  });
  const page = {
    range: { startDate: state.startTimestamp, endDate: state.endTimestamp },
    mode: filters.mode,
    meetings: await summarizeUserMeetings(
      result.meetings,
      new Map(allServers.map((server) => [server.id, server])),
    ),
    hasMore: !result.discoveryComplete,
    discoveryComplete: result.discoveryComplete,
    nextCursor: result.discoveryComplete
      ? null
      : await encodeMeetingBrowseCursor(state),
  };
  recordResponses(input.userId, result.meetings, "result");
  return page;
}
export type MeetingBrowsePage = Awaited<ReturnType<typeof listMcpMyMeetings>>;

type McpMeetingLookup = {
  userId: string;
  guildId: string;
  id: string;
  restriction?: McpTokenRestriction;
};

async function getAuthorizedMcpMeeting(input: McpMeetingLookup) {
  if (input.restriction && input.restriction.guildId !== input.guildId)
    throw new McpMeetingAccessError("Meeting access required.", "forbidden");
  const meeting = await getMeetingHistoryService(
    input.guildId,
    resolveMeetingLookupId(input.id),
  );
  if (!meeting) {
    throw new McpMeetingAccessError("Meeting not found.", "not_found");
  }
  assertMeetingChannelAllowed(meeting, input.restriction?.channelIds);
  await ensureMcpMeetingAccess({
    guildId: input.guildId,
    meeting,
    userId: input.userId,
    restricted: Boolean(input.restriction),
  });
  // Checked after access so an out-of-scope token cannot probe archive state.
  if (meeting.archivedAt)
    throw new McpMeetingAccessError("Meeting not found.", "not_found");
  return meeting;
}

export async function getMcpMeetingSummary(input: McpMeetingLookup) {
  const meeting = await getAuthorizedMcpMeeting(input);
  const channelMap = isPersonalMeeting(meeting)
    ? new Map<string, string>()
    : await resolveChannelMap(input.guildId);
  const resolveMentions = await createMeetingMentionReplacer(meeting);
  const artifactAccess = await resolveMeetingArtifactAccess(meeting);
  recordResponses(input.userId, [meeting], "detail");
  return {
    meeting: {
      ...summarizeMeeting(
        meeting,
        channelMap,
        artifactAccess,
        resolveMentions.toText,
      ),
      notes: resolveMentions.toText(meeting.notes ?? ""),
      notesVersion: meeting.notesVersion ?? 1,
      attendees: resolveMeetingAttendees(meeting),
      notesChannelId: meeting.notesChannelId,
      notesMessageId: meeting.notesMessageIds?.[0],
    },
  };
}

// `<@&` plus a 20 digit snowflake plus `>` is 24 characters; round up.
const MAX_MENTION_TOKEN_LENGTH = 32;
const MENTION_TOKEN_PATTERN = /<@[!&]?\d+>/g;

/**
 * Moves a page boundary back to just before a mention it would otherwise cut
 * in half, so a client following `nextOffset` never receives raw id fragments
 * like `<@&1` and `23>` on adjacent pages. Offsets stay in stored transcript
 * coordinates, and the page only ever gets shorter, never past `maxChars`.
 * A mention longer than the whole page is left split, since shrinking to
 * nothing would stall paging.
 */
const clampEndToWholeMention = (
  transcript: string,
  offset: number,
  end: number,
): number => {
  const searchStart = Math.max(offset, end - MAX_MENTION_TOKEN_LENGTH);
  const region = transcript.slice(searchStart, end + MAX_MENTION_TOKEN_LENGTH);
  for (const match of region.matchAll(MENTION_TOKEN_PATTERN)) {
    const tokenStart = searchStart + match.index;
    const tokenEnd = tokenStart + match[0].length;
    if (tokenStart >= end || tokenEnd <= end) continue;
    // Ending before the token would leave an empty page and stall paging when
    // the page begins inside or exactly at a mention, so the page is extended
    // to the end of that token instead. This is the only case where a page
    // exceeds maxChars, and it is bounded by one mention.
    return tokenStart > offset ? tokenStart : tokenEnd;
  }
  return end;
};

function sliceTranscript(
  transcript: string,
  transcriptWindow: TranscriptWindow,
) {
  const totalChars = transcript.length;
  const offset = Math.min(transcriptWindow.offset, totalChars);
  const requestedEnd = Math.min(offset + transcriptWindow.maxChars, totalChars);
  const end =
    requestedEnd < totalChars
      ? clampEndToWholeMention(transcript, offset, requestedEnd)
      : requestedEnd;
  const transcriptSlice = transcript.slice(offset, end);
  const nextOffset = offset + transcriptSlice.length;
  return {
    transcript: transcriptSlice,
    offset,
    totalChars,
    truncated: nextOffset < totalChars,
    nextOffset: nextOffset < totalChars ? nextOffset : undefined,
  };
}

export async function getMcpMeetingTranscript(
  input: McpMeetingLookup & {
    offset?: number;
    maxChars?: number;
  },
) {
  const meeting = await getAuthorizedMcpMeeting(input);
  const artifactAccess = await resolveMeetingArtifactAccess(meeting);
  if (!artifactAccess.transcriptAccessEnabled) {
    throw new McpMeetingAccessError(
      "Transcript access is disabled for this server.",
      "artifact_unavailable",
    );
  }
  const transcriptPayload = meeting.transcriptS3Key
    ? await fetchJsonFromS3<TranscriptPayload>(meeting.transcriptS3Key)
    : undefined;
  const resolveMentions = await createMeetingMentionReplacer(meeting);
  // Page the stored transcript, then resolve only the page. Resolution changes
  // text length and depends on a Discord lookup that can fail, so offsets
  // taken over resolved text would shift between requests and a client
  // following nextOffset would skip or repeat characters.
  //
  // offset, nextOffset, totalChars, and maxChars are therefore all in stored
  // transcript coordinates. Resolution is a display transform applied after
  // paging, so a page whose mentions resolve to longer names can exceed
  // maxChars slightly. Sizing the window to the resolved length instead would
  // put the bound and the offsets in different coordinate systems and make the
  // response shape depend on whether a Discord lookup succeeded, which is the
  // instability this ordering exists to avoid.
  const transcript = transcriptPayload?.text ?? meeting.transcript ?? "";
  const transcriptWindow = sliceTranscript(
    transcript,
    normalizeTranscriptWindow(input),
  );
  recordResponses(input.userId, [meeting], "transcript");
  return {
    meetingId: meeting.meetingId,
    id: meeting.channelId_timestamp,
    transcript: resolveMentions.toText(transcriptWindow.transcript),
    ...projectMeetingCapture(meeting),
    transcriptAvailable: Boolean(transcript),
    offset: transcriptWindow.offset,
    totalChars: transcriptWindow.totalChars,
    truncated: transcriptWindow.truncated,
    nextOffset: transcriptWindow.nextOffset,
  };
}
