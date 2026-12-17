/** @jest-environment node */
import type { MeetingData } from "../../src/types/meeting-data";
import { buildLiveResponderContext } from "../../src/services/liveResponderContextService";
import {
  getMeetingHistoryService,
  listRecentMeetingsForGuildService,
} from "../../src/services/meetingHistoryService";
import { buildPromptHistory } from "../fixtures/promptHistory";
jest.mock("../../src/services/meetingHistoryService", () => ({
  listRecentMeetingsForGuildService: jest.fn(),
  getMeetingHistoryService: jest.fn(),
}));

test("a new audience can hear prior context but a current selected-only meeting stays out", async () => {
  const prior = buildPromptHistory({
    notes: "Earlier team notes",
    participants: [{ id: "previous", username: "Previous participant" }],
  });
  const selected = buildPromptHistory({
    channelId_timestamp: "voice-1#2025-02-01T00:00:00.000Z",
    notes: "Selected meeting",
  });
  jest
    .mocked(listRecentMeetingsForGuildService)
    .mockResolvedValue([
      selected,
      prior,
      buildPromptHistory({ channelId: "unrelated" }),
    ]);
  jest
    .mocked(getMeetingHistoryService)
    .mockResolvedValueOnce({
      ...selected,
      restrictedUserIds: [],
      readerRoleIds: ["role"],
    })
    .mockResolvedValueOnce(prior);
  const meeting = {
    guildId: "guild-1",
    channelId: "voice-1",
    guild: { name: "Team" },
    voiceChannel: { name: "Room", id: "voice-1" },
    audioData: { audioFiles: [] },
  } as MeetingData;
  const context = await buildLiveResponderContext(meeting, {
    speaker: "New listener",
    timestamp: 1,
    text: "What changed?",
  });
  expect(context.variables.latestLine).toContain("What changed?");
  expect(context.variables.pastMeetings).toContain("Earlier team notes");
  expect(context.variables.pastMeetings).not.toContain("Selected meeting");
  expect(getMeetingHistoryService).toHaveBeenCalledTimes(2);
});
