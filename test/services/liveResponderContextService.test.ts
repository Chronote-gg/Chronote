/** @jest-environment node */
import type { MeetingData } from "../../src/types/meeting-data";
import { buildLiveResponderContext } from "../../src/services/liveResponderContextService";
import { listRecentMeetingsForGuildService } from "../../src/services/meetingHistoryService";
jest.mock("../../src/services/meetingHistoryService", () => ({
  listRecentMeetingsForGuildService: jest.fn(async () => []),
}));

test("uses this call without carrying earlier summaries to new listeners", async () => {
  const meeting = {
    guildId: "guild",
    guild: { name: "Team" },
    voiceChannel: { name: "Room" },
    audioData: { audioFiles: [] },
  } as MeetingData;
  const context = await buildLiveResponderContext(meeting, {
    speaker: "Reader",
    timestamp: 1,
    text: "What changed?",
  });
  expect(context.variables.latestLine).toContain("What changed?");
  expect(context.variables.pastMeetings).toBe(
    "(no past meetings pulled into context)",
  );
  expect(listRecentMeetingsForGuildService).not.toHaveBeenCalled();
});
