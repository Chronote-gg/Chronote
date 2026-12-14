import { isRestrictedGuildMeeting } from "../utils/meetingVisibility";
import type { MeetingHistory } from "../types/db";
import {
  getMeetingHistoryService,
  listAllMeetingsForGuildService,
  listRecentMeetingsForGuildService,
} from "./meetingHistoryService";

const MEETING_NAME_WORD_LIMIT = 5;
const MEETING_NAME_PATTERN = /^[A-Za-z0-9 ]+$/;
const MEETING_NAME_SUGGESTION_LIMIT = 40;

export const MEETING_NAME_REQUIREMENTS =
  "Meeting names must be 5 words or fewer and use only letters, numbers, and spaces.";

const collapseWhitespace = (value: string) => value.trim().replace(/\s+/g, " ");

export function normalizeMeetingName(
  value?: string | null,
): string | undefined {
  if (!value) return undefined;
  const trimmed = collapseWhitespace(value);
  if (!trimmed) return undefined;
  if (!MEETING_NAME_PATTERN.test(trimmed)) return undefined;
  const words = trimmed.split(" ").filter(Boolean);
  if (words.length > MEETING_NAME_WORD_LIMIT) return undefined;
  return trimmed;
}

export function buildMeetingNameKey(value: string): string {
  return collapseWhitespace(value).toLowerCase();
}

export function isMeetingNameAutoSynced(
  meetingName?: string | null,
  summaryLabel?: string | null,
): boolean {
  if (!meetingName) return true;
  if (!summaryLabel) return false;
  const normalizedMeeting = normalizeMeetingName(meetingName);
  const normalizedLabel = normalizeMeetingName(summaryLabel);
  if (!normalizedMeeting || !normalizedLabel) return false;
  return (
    buildMeetingNameKey(normalizedMeeting) ===
    buildMeetingNameKey(normalizedLabel)
  );
}

function resolveMeetingNameCandidate(
  meeting: MeetingHistory,
  excludeMeetingId?: string,
): string | undefined {
  if (
    isRestrictedGuildMeeting(meeting) ||
    meeting.meetingId === excludeMeetingId
  )
    return undefined;
  return normalizeMeetingName(meeting.meetingName ?? meeting.summaryLabel);
}

function trimNameForSuffix(value: string): string {
  const tokens = collapseWhitespace(value).split(" ").filter(Boolean);
  if (tokens.length >= MEETING_NAME_WORD_LIMIT) {
    return tokens.slice(0, MEETING_NAME_WORD_LIMIT - 1).join(" ");
  }
  return tokens.join(" ");
}

async function readExistingMeetingNameKeys(params: {
  guildId: string;
  excludeMeetingId?: string;
  desiredKey: string;
  baseKey: string;
  signal?: AbortSignal;
}) {
  const rows = await listAllMeetingsForGuildService(
    params.guildId,
    params.signal,
  );
  const existing = new Set<string>();
  const prefix = params.baseKey + " ";
  for (const row of rows) {
    if (row.meetingId === params.excludeMeetingId) continue;
    // Index content only identifies possible naming collisions. Current rows
    // decide whether the name still exists and is safe to consider.
    const candidate = normalizeMeetingName(row.meetingName ?? row.summaryLabel);
    if (!candidate) continue;
    const key = buildMeetingNameKey(candidate);
    if (key !== params.desiredKey && !key.startsWith(prefix)) continue;
    const current = await getMeetingHistoryService(
      row.guildId,
      row.channelId_timestamp,
      params.signal,
    );
    if (!current) continue;
    const name = resolveMeetingNameCandidate(current, params.excludeMeetingId);
    if (name) existing.add(buildMeetingNameKey(name));
  }
  return existing;
}

export async function resolveUniqueMeetingName(params: {
  guildId: string;
  desiredName: string;
  excludeMeetingId?: string;
  signal?: AbortSignal;
}): Promise<string> {
  const desiredKey = buildMeetingNameKey(params.desiredName);
  const baseName = trimNameForSuffix(params.desiredName);
  const existing = await readExistingMeetingNameKeys({
    ...params,
    desiredKey,
    baseKey: buildMeetingNameKey(baseName),
  });
  if (!existing.has(desiredKey)) return params.desiredName;

  let suffix = 2;
  let candidate = `${baseName} ${suffix}`;
  while (existing.has(buildMeetingNameKey(candidate))) {
    suffix += 1;
    candidate = `${baseName} ${suffix}`;
  }
  return candidate;
}

export async function resolveMeetingNameFromSummary(params: {
  guildId: string;
  meetingId?: string;
  summaryLabel?: string | null;
  signal?: AbortSignal;
}): Promise<string | undefined> {
  const normalized = normalizeMeetingName(params.summaryLabel ?? undefined);
  if (!normalized) return undefined;
  return resolveUniqueMeetingName({
    guildId: params.guildId,
    desiredName: normalized,
    excludeMeetingId: params.meetingId,
    signal: params.signal,
  });
}

export async function listRecentMeetingNamesForPrompt(params: {
  guildId?: string;
  excludeMeetingId?: string;
  limit?: number;
  signal?: AbortSignal;
}): Promise<string> {
  if (!params.guildId) return "None.";
  const limit = params.limit ?? MEETING_NAME_SUGGESTION_LIMIT;
  const meetings = await listRecentMeetingsForGuildService(
    params.guildId,
    limit,
    {
      includeArchived: true,
      ...(params.signal ? { signal: params.signal } : {}),
    },
  );
  const names: string[] = [];
  const seen = new Set<string>();
  for (const meeting of meetings) {
    const indexedName = resolveMeetingNameCandidate(
      meeting,
      params.excludeMeetingId,
    );
    if (!indexedName || seen.has(buildMeetingNameKey(indexedName))) continue;
    const current = await getMeetingHistoryService(
      params.guildId,
      meeting.channelId_timestamp,
      params.signal,
    );
    if (!current || current.status === "cancelled") continue;
    const candidate = resolveMeetingNameCandidate(
      current,
      params.excludeMeetingId,
    );
    if (!candidate) continue;
    const key = buildMeetingNameKey(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(candidate);
  }
  if (names.length === 0) {
    return "None.";
  }
  return names.map((name) => `- ${name}`).join("\n");
}
