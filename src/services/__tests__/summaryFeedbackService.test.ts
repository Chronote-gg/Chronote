import { currentMember } from "../../testSupport/meetingReader";
jest.mock("../guildHistoryAuthorityService", () => ({
  readGuildPrincipal: async () => currentMember(),
}));
import { getFeedbackRepository } from "../../repositories/feedbackRepository";
import { getMockStore, resetMockStore } from "../../repositories/mockStore";
import { submitMeetingSummaryFeedback } from "../summaryFeedbackService";

function feedbackFixture() {
  const store = getMockStore();
  const guildId = store.userGuilds[0].id;
  const meeting = store.meetingHistoryByGuild.get(guildId)?.[0];
  if (!meeting) throw new Error("Missing meeting fixture");
  meeting.additionalReaderIds = ["user-1", "user-3"];
  return { guildId, meeting };
}

describe("submitMeetingSummaryFeedback", () => {
  beforeEach(() => {
    resetMockStore();
  });

  it("stores feedback for an existing meeting", async () => {
    const { guildId, meeting } = feedbackFixture();

    const result = await submitMeetingSummaryFeedback({
      guildId,
      channelIdTimestamp: meeting.channelId_timestamp,
      userId: "user-1",
      userTag: "User#0001",
      displayName: "User",
      rating: "up",
      comment: "Great summary.",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.historyFound).toBe(true);

    const fetched = await getFeedbackRepository().get(
      result.record.pk,
      result.record.sk,
    );
    expect(fetched).toBeDefined();
    expect(fetched?.rating).toBe("up");
    expect(fetched?.comment).toBe("Great summary.");
    expect(fetched?.summarySentence).toBe(meeting.summarySentence);
  });

  it("refuses a restricted meeting's feedback from an excluded user", async () => {
    const guildId = getMockStore().userGuilds[0].id;
    const meeting = getMockStore().meetingHistoryByGuild.get(guildId)?.[0];
    if (!meeting) throw new Error("Missing meeting fixture");
    meeting.restrictedUserIds = ["invited"];

    await expect(
      submitMeetingSummaryFeedback({
        guildId,
        channelIdTimestamp: meeting.channelId_timestamp,
        userId: "excluded",
        rating: "up",
      }),
    ).resolves.toMatchObject({ ok: false });
  });

  it("requires meeting access when a member can see the Discord post", async () => {
    const store = getMockStore();
    const guildId = store.userGuilds[0].id;
    const meeting = store.meetingHistoryByGuild.get(guildId)![0];
    await expect(
      submitMeetingSummaryFeedback({
        guildId,
        channelIdTimestamp: meeting.channelId_timestamp,
        userId: "other",
        rating: "up",
      }),
    ).resolves.toMatchObject({ ok: false });
  });
  it("stores feedback even if meeting is missing", async () => {
    const result = await submitMeetingSummaryFeedback({
      guildId: "missing",
      channelIdTimestamp: "missing#2025-01-01T00:00:00.000Z",
      userId: "user-2",
      rating: "down",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.historyFound).toBe(false);
  });

  it("trims long comments", async () => {
    const { guildId, meeting } = feedbackFixture();

    const comment = "a".repeat(1205);
    const result = await submitMeetingSummaryFeedback({
      guildId,
      channelIdTimestamp: meeting.channelId_timestamp,
      userId: "user-3",
      rating: "down",
      comment,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.record.comment?.length).toBe(1000);
  });
});
