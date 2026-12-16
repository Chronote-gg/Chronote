import { setTimeout as pause } from "node:timers/promises";
import { getMeetingFinishRepository } from "../repositories/meetingFinishRepository";
import type { MeetingHistory } from "../types/db";
import { config } from "./configService";
import { resolveMeetingMemory } from "./meetingMemoryService";
import { createDiscordMessageTransport } from "./discordMessageEditor";
import type { MeetingFinishDeps } from "./meetingFinish";
import { defaultFinishFollowOns } from "./meetingFinishFollowOns";
import { MS_PER_SECOND } from "./meetingFinishTerminal";
import {
  ensureMeetingNotes,
  ensureMeetingSummaries,
} from "./meetingNotesService";
import { uploadVerifiedObjectToS3 } from "./storageService";
import { claimSummaryUpgrade } from "./summaryUpgradeService";

function claimHistoryUpgrade(history: MeetingHistory) {
  const startTime = new Date(history.timestamp);
  return claimSummaryUpgrade({
    guildId: history.guildId,
    meetingId: history.meetingId,
    transcribeMeeting: history.transcribeMeeting,
    generateNotes: history.generateNotes,
    notesText: history.notes,
    processing: history.processing,
    startTime,
    endTime: new Date(startTime.getTime() + history.duration * MS_PER_SECOND),
  });
}

export function defaultMeetingFinishDeps(): MeetingFinishDeps {
  const transport = createDiscordMessageTransport({
    token: config.discord.botToken,
  });
  return {
    repository: getMeetingFinishRepository(),
    transport,
    upload: uploadVerifiedObjectToS3,
    memory: resolveMeetingMemory,
    notes: ensureMeetingNotes,
    summaries: ensureMeetingSummaries,
    claimUpgrade: claimHistoryUpgrade,
    followOns: defaultFinishFollowOns(transport),
    nowMs: Date.now,
    pause: async (delayMs, signal) => {
      await pause(delayMs, undefined, { signal });
    },
    schedule(run, delayMs) {
      const timer = setTimeout(() => void run(), delayMs);
      timer.unref();
      return () => clearTimeout(timer);
    },
  };
}
