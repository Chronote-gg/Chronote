import type { MeetingData } from "../types/meeting-data";
import { config } from "./configService";
import { formatParticipantLabel } from "../utils/participants";
import { toIsoString } from "../utils/time";

type Line = { ts: number; speaker: string; text: string };
export type LatestUtterance = {
  speaker: string;
  text: string;
  timestamp: number;
};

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
  };
}

export function buildLiveResponderContext(
  meeting: MeetingData,
  latest: LatestUtterance,
): LiveResponderContext {
  const windowLines = collectWindowLines(meeting);

  const windowBlock =
    windowLines.length > 0
      ? windowLines.map(formatLine).join("\n")
      : "(no recent transcript lines)";

  return {
    variables: {
      latestLine: formatLine({
        ts: latest.timestamp,
        speaker: latest.speaker,
        text: latest.text,
      }),
      recentTranscript: windowBlock,
      // The prompt expects this field, but a shared call cannot prove access for every listener.
      pastMeetings: "(no past meetings pulled into context)",
      serverName: meeting.guild.name,
      channelName: meeting.voiceChannel.name,
      windowLines: config.liveVoice.windowLines,
      windowSeconds: config.liveVoice.windowSeconds,
    },
    debug: {
      windowLines: windowLines.length,
    },
  };
}
