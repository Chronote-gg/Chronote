import type { MeetingData } from "../../src/types/meeting-data";

export const makeLiveMeeting = (
  overrides?: Partial<MeetingData>,
): MeetingData =>
  ({
    guildId: "guild-1",
    meetingId: "meeting-1",
    voiceChannel: { id: "voice-1", name: "General" },
    startTime: new Date("2025-01-01T00:00:00.000Z"),
    attendance: new Set<string>(),
    finishing: false,
    finished: false,
    ...overrides,
  }) as MeetingData;
