import { config } from "./configService";
import type { MeetingAccessContext } from "./guildReaderService";
import { createHash } from "node:crypto";
import type { McpTokenRestriction } from "../types/mcpOAuth";
import type { MeetingBrowseFilters } from "../types/meetingBrowse";
import { McpMeetingAccessError } from "./mcpMeetingErrors";
import { resolveMcpServerAccess } from "./mcpMeetingServers";
import {
  decodeMeetingBrowseCursor,
  InvalidMeetingBrowseCursorError,
  meetingBrowseFingerprint,
  type MeetingBrowseCursorPayload,
  type MeetingBrowseSource,
} from "./meetingBrowseCursor";

export const MIN_TIMESTAMP_ISO = "1970-01-01T00:00:00.000Z";
const MS_PER_DAY = 1000 * 60 * 60 * 24;

export type McpMyMeetingsMode = "attended" | "accessible";
export type McpMyMeetingsRange = "all" | "today" | "past_7_days" | "custom";

export type ListMcpMyMeetingsInput = {
  browse?: MeetingBrowseFilters;
  // Request-local readers used to select Ask sources, never serialized into a cursor.
  discoveryAccess?: MeetingAccessContext;
  // Optional service-side restriction on guild records. Personal grants are independent.
  eligibleGuildIds?: string[];
  userId: string;
  mode?: McpMyMeetingsMode;
  range?: McpMyMeetingsRange;
  limit?: number;
  cursor?: string;
  startDate?: string;
  endDate?: string;
  timeZoneOffsetMinutes?: number;
  serverIds?: string[];
  tags?: string[];
  archivedOnly?: boolean;
  includeArchived?: boolean;
  restriction?: McpTokenRestriction;
};

type MyMeetingsCursor = {
  timestamp: string;
  identity: string;
  startDate?: string;
  endDate?: string;
  mode?: McpMyMeetingsMode;
  serverIds?: string[];
  tags?: string[];
  archivedOnly?: boolean;
  includeArchived?: boolean;
};

export type ResolvedMyMeetingsFilters = {
  mode: McpMyMeetingsMode;
  serverIds?: string[];
  tags?: string[];
  archivedOnly?: boolean;
  includeArchived?: boolean;
};

const normalizeInputDateIso = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new McpMeetingAccessError(
      "Invalid meeting date range.",
      "bad_request",
    );
  }
  return date.toISOString();
};

const resolveTodayStartIso = (nowMs: number, timeZoneOffsetMinutes = 0) => {
  const localMs = nowMs - timeZoneOffsetMinutes * 60 * 1000;
  const localDate = new Date(localMs);
  const localStartMs = Date.UTC(
    localDate.getUTCFullYear(),
    localDate.getUTCMonth(),
    localDate.getUTCDate(),
  );
  return new Date(
    localStartMs + timeZoneOffsetMinutes * 60 * 1000,
  ).toISOString();
};

const resolveMyMeetingsRange = (input: ListMcpMyMeetingsInput) =>
  input.range ?? (input.startDate ? "custom" : "past_7_days");

const assertMyMeetingsDateRangeInput = (
  input: ListMcpMyMeetingsInput,
  range: McpMyMeetingsRange,
) => {
  if (input.range && range !== "custom" && (input.startDate || input.endDate)) {
    throw new McpMeetingAccessError(
      "startDate and endDate are only allowed when range is custom.",
      "bad_request",
    );
  }
  if (range === "custom" && !input.startDate) {
    throw new McpMeetingAccessError(
      "startDate is required when range is custom.",
      "bad_request",
    );
  }
};

const MY_MEETINGS_CURSOR_ERROR = "Invalid My Meetings cursor.";

const assertIsoTimestamp = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || date.toISOString() !== value) {
    throw new McpMeetingAccessError(MY_MEETINGS_CURSOR_ERROR, "bad_request");
  }
};

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const hasValidCursorFilters = (value: object) =>
  (!("mode" in value) ||
    value.mode === "attended" ||
    value.mode === "accessible") &&
  (!("serverIds" in value) || isStringArray(value.serverIds)) &&
  (!("tags" in value) || isStringArray(value.tags)) &&
  (!("archivedOnly" in value) || typeof value.archivedOnly === "boolean") &&
  (!("includeArchived" in value) || typeof value.includeArchived === "boolean");

const isMyMeetingsCursor = (value: unknown): value is MyMeetingsCursor =>
  typeof value === "object" &&
  value !== null &&
  "timestamp" in value &&
  "identity" in value &&
  typeof value.timestamp === "string" &&
  typeof value.identity === "string" &&
  value.identity.trim().length > 0 &&
  (!("startDate" in value) || typeof value.startDate === "string") &&
  (!("endDate" in value) || typeof value.endDate === "string") &&
  hasValidCursorFilters(value);

const decodeMyMeetingsCursor = (cursor?: string) => {
  if (!cursor) return undefined;
  try {
    const decoded: unknown = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
    if (!isMyMeetingsCursor(decoded)) {
      throw new McpMeetingAccessError(MY_MEETINGS_CURSOR_ERROR, "bad_request");
    }
    assertIsoTimestamp(decoded.timestamp);
    if (decoded.startDate) assertIsoTimestamp(decoded.startDate);
    if (decoded.endDate) assertIsoTimestamp(decoded.endDate);
    return decoded;
  } catch (error) {
    if (error instanceof McpMeetingAccessError) throw error;
    throw new McpMeetingAccessError(MY_MEETINGS_CURSOR_ERROR, "bad_request");
  }
};

const resolveMyMeetingsStartDate = (
  input: ListMcpMyMeetingsInput,
  range: McpMyMeetingsRange,
  nowMs: number,
  cursor?: MyMeetingsCursor,
) => {
  if (input.startDate) return normalizeInputDateIso(input.startDate);
  if (cursor?.startDate) return cursor.startDate;
  if (range === "today") {
    return resolveTodayStartIso(nowMs, input.timeZoneOffsetMinutes);
  }
  if (range === "past_7_days") {
    return new Date(nowMs - 7 * MS_PER_DAY).toISOString();
  }
  return MIN_TIMESTAMP_ISO;
};

const assertMyMeetingsDateRangeOrder = (startDate: string, endDate: string) => {
  if (Date.parse(startDate) <= Date.parse(endDate)) return;
  throw new McpMeetingAccessError("Invalid meeting date range.", "bad_request");
};

const resolveMyMeetingsDateRange = (input: ListMcpMyMeetingsInput) => {
  const nowMs = config.mock.fixedNowMs ?? Date.now();
  const decodedCursor = decodeMyMeetingsCursor(input.cursor);
  const requestedEndDate = input.endDate
    ? normalizeInputDateIso(input.endDate)
    : (decodedCursor?.endDate ?? new Date(nowMs).toISOString());
  const endDate =
    decodedCursor && decodedCursor.timestamp < requestedEndDate
      ? decodedCursor.timestamp
      : requestedEndDate;
  const range = resolveMyMeetingsRange(input);
  assertMyMeetingsDateRangeInput(input, range);
  const startDate = resolveMyMeetingsStartDate(
    input,
    range,
    nowMs,
    decodedCursor,
  );
  assertMyMeetingsDateRangeOrder(startDate, endDate);

  return { startDate, endDate, cursor: decodedCursor };
};

const resolveMyMeetingsFilters = (
  input: ListMcpMyMeetingsInput,
  cursor?: MyMeetingsCursor,
): ResolvedMyMeetingsFilters => ({
  mode: input.mode ?? cursor?.mode ?? "attended",
  serverIds: input.serverIds ?? cursor?.serverIds,
  tags: input.tags ?? cursor?.tags,
  archivedOnly: input.archivedOnly ?? cursor?.archivedOnly,
  includeArchived: input.includeArchived ?? cursor?.includeArchived,
});

const filterMcpServers = (
  servers: Array<{ id: string; name: string; icon?: string | null }>,
  serverIds?: string[],
) => {
  if (!serverIds?.length) return servers;
  const requested = new Set(serverIds);
  return servers.filter((server) => requested.has(server.id));
};

function browseRequestFingerprint(
  input: ListMcpMyMeetingsInput,
  filters: ResolvedMyMeetingsFilters,
  limit: number,
) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        portal: Boolean(input.browse),
        mode: filters.mode,
        range: resolveMyMeetingsRange(input),
        startDate: input.startDate
          ? normalizeInputDateIso(input.startDate)
          : null,
        endDate: input.endDate ? normalizeInputDateIso(input.endDate) : null,
        timeZoneOffsetMinutes: input.timeZoneOffsetMinutes ?? 0,
        limit,
        serverIds: [...new Set(filters.serverIds ?? [])].sort(),
        eligibleGuildIds: input.eligibleGuildIds?.slice().sort(),
        tags: [
          ...new Set((filters.tags ?? []).map((tag) => tag.toLowerCase())),
        ].sort(),
        archivedOnly: filters.archivedOnly ?? false,
        includeArchived: filters.includeArchived ?? false,
        restriction: input.restriction ?? null,
      }),
    )
    .digest("hex");
}

function restoreLegacyBrowseInput(
  input: ListMcpMyMeetingsInput,
  state: MeetingBrowseCursorPayload,
) {
  if (!input.browse && state.legacy) {
    const previous = state.legacy;
    return {
      ...input,
      mode: input.mode ?? previous.mode,
      range: input.range ?? previous.range,
      startDate: input.startDate ?? previous.startDate,
      endDate: input.endDate ?? previous.endDate,
      timeZoneOffsetMinutes:
        input.timeZoneOffsetMinutes ?? previous.timeZoneOffsetMinutes,
      serverIds: input.serverIds ?? previous.serverIds,
      tags: input.tags ?? previous.tags,
      archivedOnly: input.archivedOnly ?? previous.archivedOnly,
      includeArchived: input.includeArchived ?? previous.includeArchived,
    };
  }
  return input;
}

async function resolveMeetingBrowseFilters(
  input: ListMcpMyMeetingsInput,
  limit: number,
) {
  const v2 = input.cursor?.includes(".") === true;
  if (input.browse && input.cursor && !v2)
    throw new McpMeetingAccessError("Invalid Meetings cursor.", "bad_request");
  const browse: MeetingBrowseFilters = input.browse ?? {
    scope: { kind: "all" },
    attendedOnly: false,
  };
  let state: MeetingBrowseCursorPayload | undefined;
  if (v2 && input.cursor) {
    try {
      state = await decodeMeetingBrowseCursor(
        input.cursor,
        input.userId,
        browse,
      );
    } catch (error) {
      if (error instanceof InvalidMeetingBrowseCursorError)
        throw new McpMeetingAccessError(error.message, "bad_request");
      throw error;
    }
    input = restoreLegacyBrowseInput(input, state);
  }
  const legacyRange = resolveMyMeetingsDateRange({
    ...input,
    cursor: v2 ? undefined : input.cursor,
  });
  const filters = resolveMyMeetingsFilters(input, legacyRange.cursor);
  // Bind all server-side choices, including legacy restrictions and the range preset.
  // Fixed computed date bounds live in the snapshot rather than changing with the clock.
  const requestFingerprint = browseRequestFingerprint(input, filters, limit);
  if (state) {
    if (state.requestFingerprint !== requestFingerprint)
      throw new McpMeetingAccessError(
        "Invalid Meetings cursor filters.",
        "bad_request",
      );
  }
  return { input, browse, state, legacyRange, filters, requestFingerprint };
}

function meetingBrowseSources(
  input: ListMcpMyMeetingsInput,
  browse: MeetingBrowseFilters,
  servers: ReturnType<typeof filterMcpServers>,
  sharedGuildIds: string[],
) {
  const sources: MeetingBrowseSource[] = [];
  if (!input.restriction)
    sources.push({ kind: "user", id: input.userId, exhausted: false });
  for (const server of servers) {
    if (input.eligibleGuildIds && !input.eligibleGuildIds.includes(server.id))
      continue;
    if (
      browse.scope.kind !== "personal" &&
      (browse.scope.kind !== "guild" || browse.scope.serverId === server.id)
    )
      sources.push({ kind: "guild", id: server.id, exhausted: false });
  }
  if (!input.restriction && browse.scope.kind !== "guild") {
    for (const id of sharedGuildIds) {
      if (!input.serverIds?.length || input.serverIds.includes(id))
        sources.push({ kind: "guild_share", id, exhausted: false });
    }
  }
  return sources;
}

export async function prepareMcpMeetingBrowse(
  input: ListMcpMyMeetingsInput,
  limit: number,
) {
  const prepared = await resolveMeetingBrowseFilters(input, limit);
  input = prepared.input;
  const { browse, legacyRange, filters, requestFingerprint } = prepared;
  let state = prepared.state;
  const accessContext: MeetingAccessContext =
    (!input.cursor && input.discoveryAccess) || new Map();
  const { servers: allServers, sharedGuildIds } = await resolveMcpServerAccess(
    {
      userId: input.userId,
      restriction: input.restriction,
      selectedGuildId:
        browse.scope.kind === "guild" ? browse.scope.serverId : undefined,
    },
    accessContext,
  );
  const servers = filterMcpServers(allServers, filters.serverIds);
  if (!state) {
    state = {
      version: 2,
      actorId: input.userId,
      filterFingerprint: meetingBrowseFingerprint(browse),
      requestFingerprint,
      startTimestamp: legacyRange.startDate,
      endTimestamp: legacyRange.endDate,
      expiresAt: Date.now() + 3600000,
      sources: meetingBrowseSources(input, browse, servers, sharedGuildIds),
      pending: [],
      watermark: legacyRange.cursor
        ? {
            timestamp: legacyRange.cursor.timestamp,
            identity: legacyRange.cursor.identity,
          }
        : undefined,
    };
    if (!input.browse)
      state.legacy = {
        ...filters,
        range: resolveMyMeetingsRange(input),
        startDate: input.startDate,
        endDate: input.endDate,
        timeZoneOffsetMinutes: input.timeZoneOffsetMinutes,
      };
  }
  return {
    input,
    browse,
    filters,
    state,
    sharedGuildIds,
    allServers,
    accessContext,
  };
}
