import type { MeetingHistory } from "../types/db";

export const makeNotionMeetings = (ownerUserId: string) => {
  const meeting: MeetingHistory = {
    guildId: "guild-1",
    channelId_timestamp: "channel-1#2026-05-08T12:00:00.000Z",
    meetingId: "meeting-1",
    channelId: "channel-1",
    timestamp: "2026-05-08T12:00:00.000Z",
    notes: "Meeting notes",
    notesVersion: 4,
    participants: [],
    duration: 600,
    transcribeMeeting: true,
    generateNotes: true,
  };

  const personalMeeting: MeetingHistory = {
    ...meeting,
    guildId: `personal:${ownerUserId}`,
    channelId_timestamp: "personal#2026-05-08T12:00:00.000Z",
    channelId: "personal",
    ownershipScope: "personal",
    ownerUserId,
    meetingCreatorId: ownerUserId,
  };
  return { meeting, personalMeeting };
};
