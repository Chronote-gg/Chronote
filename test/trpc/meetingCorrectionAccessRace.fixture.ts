import { expect, jest } from "@jest/globals";
import { getMeetingUpdateDeliveryRepository } from "../../src/db";
import { getMockStore } from "../../src/repositories/mockStore";
import { updateSavedMeetingAccess } from "../../src/repositories/savedMeetingAccessRepository";
import { generateMeetingSummaries } from "../../src/services/meetingSummaryService";
import { updateMeeting } from "../../src/services/meetingUpdateService";
import type { MeetingHistory } from "../../src/types/db";

export function revokeAccessDuringCorrection(history: MeetingHistory) {
  const { createMeetingUpdateService } = jest.requireActual<
    typeof import("../../src/services/meetingUpdateService")
  >("../../src/services/meetingUpdateService");
  getMockStore().meetingHistoryByGuild.set(history.guildId, [
    structuredClone(history),
  ]);
  const repository = getMeetingUpdateDeliveryRepository();
  jest.mocked(updateMeeting).mockImplementationOnce(
    createMeetingUpdateService({
      repository,
      ready: async () => {},
      syncNotes: async () => {},
    }),
  );
  jest.mocked(generateMeetingSummaries).mockImplementationOnce(async () => {
    expect(await updateSavedMeetingAccess(history, [])).toBe(true);
    return { summarySentence: "Synthetic updated summary" };
  });
  return () =>
    repository.getStrong({
      guildId: history.guildId,
      channelId_timestamp: history.channelId_timestamp,
    });
}
