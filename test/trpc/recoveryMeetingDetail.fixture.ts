import type { MeetingHistory } from "../../src/types/db";

export function recoveryMeetingDetailHistory(
  meetingId: string,
): MeetingHistory {
  return {
    guildId: "guild-1",
    channelId_timestamp: meetingId,
    meetingId: "meeting-1",
    channelId: "channel-1",
    timestamp: "2025-01-01T00:00:00.000Z",
    participants: [],
    duration: 60,
    transcribeMeeting: true,
    generateNotes: true,
    notes: "",
    status: "processing",
    recovery: {
      disposition: "needs_reconciliation",
      stage: "delivery",
      reason: "delivery_uncertain",
      attempt: 1,
      executionVersion: 1,
      retry: { maxAttempts: 3, nextAttemptAt: null },
    },
    processing: { transcription: "empty", notes: "skipped" },
  };
}
