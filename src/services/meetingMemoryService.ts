import type { MeetingHistory } from "../types/db";
import type { MeetingNotesInput } from "../types/meeting-data";
import { config } from "./configService";
import { listRecentMeetingsForChannelService } from "./meetingHistoryService";
import { readMemoryPolicy, type MemoryPolicy } from "./meetingMemoryPolicy";
import { sharedRecording, sourceTopic } from "./meetingMemoryTopics";

const MAX_TOPICS = 5;

function latestTopics(
  rows: MeetingHistory[],
  target: MeetingHistory,
  policy: MemoryPolicy,
  limit: number,
) {
  const topics = new Map<string, string>();
  const now = Date.now();
  for (const source of rows) {
    if (
      source.guildId !== target.guildId ||
      source.channelId !== target.channelId ||
      source.textChannelId !== target.textChannelId ||
      source.meetingId === target.meetingId ||
      !(Date.parse(source.timestamp) < Date.parse(target.timestamp))
    )
      continue;
    const topic = sourceTopic(source, policy, now);
    if (topic) topics.set(topic.toLowerCase(), topic);
    if (topics.size >= limit) break;
  }
  return Array.from(topics.values());
}

/** No memory dependency may hold up or veto a recording's own notes. */
export async function resolveMeetingMemory(
  row: MeetingHistory,
  signal: AbortSignal,
): Promise<MeetingNotesInput["meetingMemory"]> {
  if (!config.context.enableMemory || !sharedRecording(row)) return;
  const limit = Math.min(config.context.memoryDepth, MAX_TOPICS);
  if (!Number.isInteger(limit) || limit < 1) return;
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
  try {
    const policy = await readMemoryPolicy(row.guildId, bounded);
    if (!policy?.enabled || !(Date.parse(row.timestamp) > policy.since)) return;
    // Channel queries use consistent reads on the base table. The current
    // meeting also occupies a position in the recency window.
    const rows = await listRecentMeetingsForChannelService(
      row.guildId,
      row.channelId,
      limit + 1,
      bounded,
    );
    const topics = latestTopics(rows, row, policy, limit);
    if ((await readMemoryPolicy(row.guildId, bounded))?.epoch !== policy.epoch)
      return;
    bounded.throwIfAborted();
    return { epoch: policy.epoch, topics };
  } catch {
    signal.throwIfAborted();
    console.warn("Meeting memory unavailable. Generating notes without it.");
    return undefined;
  }
}

/** Only enrich the first notes request for a recording. */
export async function prepareMeetingMemory(
  resolve: typeof resolveMeetingMemory | undefined,
  { row, signal }: { row: MeetingHistory; signal: AbortSignal },
  notes: MeetingNotesInput,
) {
  if (
    !resolve ||
    notes.memoryDisabledAtCapture ||
    !notes.generateNotes ||
    notes.notesText ||
    !notes.finalTranscript?.trim() ||
    notes.processing?.notes
  )
    return;
  notes.meetingMemory = await resolve(row, signal);
  signal.throwIfAborted();
}
