import { isRestrictedGuildMeeting } from "../utils/meetingVisibility";
import { MeetingData } from "../types/meeting-data";
import {
  getMeetingHistoryService,
  listRecentMeetingsForGuildService,
} from "./meetingHistoryService";
import type { MeetingHistory } from "../types/db";
import { config } from "./configService";
import { normalizeTags } from "../utils/tags";
import { formatParticipantLabel } from "../utils/participants";
import { formatLongDate, toIsoString } from "../utils/time";

type Line = { ts: number; speaker: string; text: string };
export type LatestUtterance = {
  speaker: string;
  text: string;
  timestamp: number;
};

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen).trimEnd() + "...";
}

function formatLine(line: Line): string {
  const time = toIsoString(line.ts);
  return `${time} ${line.speaker}: ${line.text}`;
}

function collectWindowLines(meeting: MeetingData): Line[] {
  const now = Date.now();
  const maxAgeMs = config.liveVoice.windowSeconds * 1000;
  const maxLines = config.liveVoice.windowLines;

  const all = meeting.audioData.audioFiles
    .filter((f) => f.transcript && f.transcript.length > 0)
    .map((f) => ({
      ts: f.timestamp ?? now,
      speaker: getSpeakerLabel(meeting, f.userId),
      text: f.transcript!,
    }))
    .sort((a, b) => a.ts - b.ts);

  const recentByTime =
    maxAgeMs > 0 ? all.filter((l) => l.ts >= now - maxAgeMs) : all;
  const trimmed =
    maxLines > 0 ? recentByTime.slice(-maxLines) : recentByTime.slice();
  return trimmed;
}

function getSpeakerLabel(meeting: MeetingData, userId: string): string {
  const participant = meeting.participants.get(userId);
  return formatParticipantLabel(participant, {
    includeUsername: false,
    fallbackName: userId,
  });
}

export type LiveResponderVariables = {
  latestLine: string;
  recentTranscript: string;
  pastMeetings: string;
  serverName: string;
  channelName: string;
  windowLines: number;
  windowSeconds: number;
};

export interface LiveResponderContext {
  variables: LiveResponderVariables;
  debug: {
    windowLines: number;
    pastMeetings: Array<{ meetingId: string; timestamp: string }>;
  };
}

async function listSharedResponderMeetings(meeting: MeetingData) {
  const maxPast = config.liveVoice.pastMeetingsMax;
  if (!maxPast) return [];
  const tags = normalizeTags(meeting.tags || []) ?? [];
  const matches = (history: MeetingHistory) =>
    !history.archivedAt &&
    history.status !== "cancelled" &&
    (!meeting.channelId || history.channelId === meeting.channelId) &&
    (!tags.length || history.tags?.some((tag) => tags.includes(tag)));
  const candidates = await listRecentMeetingsForGuildService(
    meeting.guildId,
    maxPast * 2,
  );
  const pastMeetings: MeetingHistory[] = [];
  for (const candidate of candidates.filter(matches)) {
    const history = await getMeetingHistoryService(
      meeting.guildId,
      candidate.channelId_timestamp,
    );
    if (history && matches(history) && !isRestrictedGuildMeeting(history))
      pastMeetings.push(history);
    if (pastMeetings.length >= maxPast) break;
  }
  return pastMeetings;
}

export async function buildLiveResponderContext(
  meeting: MeetingData,
  latest: LatestUtterance,
): Promise<LiveResponderContext> {
  const windowLines = collectWindowLines(meeting);

  const pastMeetings = await listSharedResponderMeetings(meeting);

  const pastBlocks = pastMeetings.map((m) => {
    const date = formatLongDate(m.timestamp);
    const tagText = m.tags?.length ? `Tags: ${m.tags.join(", ")}` : "";
    const summary =
      m.summarySentence?.trim() ||
      truncate((m.notes || "").trim(), config.liveVoice.pastMeetingsMaxChars) ||
      "(no notes)";
    const name = m.meetingName?.trim() || m.summaryLabel?.trim();
    const tagLine = tagText ? `  ${tagText}\n` : "";
    const nameLine = name ? `  Name: ${name}\n` : "";
    return `- Meeting ${date}\n${tagLine}${nameLine}  Summary: ${summary}`;
  });

  const windowBlock =
    windowLines.length > 0
      ? windowLines.map(formatLine).join("\n")
      : "(no recent transcript lines)";

  const pastBlock =
    pastBlocks.length > 0
      ? pastBlocks.join("\n\n")
      : "(no past meetings pulled into context)";

  return {
    variables: {
      latestLine: formatLine({
        ts: latest.timestamp,
        speaker: latest.speaker,
        text: latest.text,
      }),
      recentTranscript: windowBlock,
      pastMeetings: pastBlock,
      serverName: meeting.guild.name,
      channelName: meeting.voiceChannel.name,
      windowLines: config.liveVoice.windowLines,
      windowSeconds: config.liveVoice.windowSeconds,
    },
    debug: {
      windowLines: windowLines.length,
      pastMeetings: pastMeetings.map((m) => ({
        meetingId: m.meetingId,
        timestamp: m.timestamp,
      })),
    },
  };
}
