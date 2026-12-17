import { currentMember } from "../../src/testSupport/meetingReader";
jest.mock("../../src/services/guildHistoryAuthorityService", () => ({
  readGuildPrincipal: async () => currentMember(),
}));
import {
  persistCompletedAskRun,
  getSharedConversationWithMessages,
  setAskConversationVisibility,
} from "../../src/services/askConversationService";
import { getMockStore, resetMockStore } from "../../src/repositories/mockStore";
import { getAskConversationRepository } from "../../src/repositories/askConversationRepository";

jest.mock("../../src/services/askService", () => ({
  answerQuestionService: jest.fn(),
}));

async function sharedConversationFixture() {
  const store = getMockStore(),
    repo = getAskConversationRepository();
  const userId = store.user.id,
    guildId = store.userGuilds[0].id;
  const shared = (await repo.listConversations(userId, guildId)).find(
    (item) => item.visibility === "server",
  );
  if (!shared) throw new Error("Missing shared conversation fixture");
  return { repo, userId, guildId, shared };
}

describe("completed Ask run projection", () => {
  beforeEach(() => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-11-17T00:00:00.000Z"));
    resetMockStore();
  });
  afterEach(() => jest.restoreAllMocks());
  it("reprojects a completed send once with stable message identities and no private history", async () => {
    const store = getMockStore();
    const input = {
      userId: store.user.id,
      guildId: store.userGuilds[0].id,
      conversationId: "run-conversation",
      requestId: "request-1",
      question: "Which launch date?",
      createdAt: "2026-11-17T00:00:00.000Z",
      completedAt: "2026-11-17T00:00:02.000Z",
      result: {
        answer: "Friday.",
        citations: [],
        sourceMeetingIds: ["voice#2026-10-01T00:00:00.000Z"],
      },
    };
    const a = await persistCompletedAskRun(input);
    const b = await persistCompletedAskRun(input);
    expect(a.messages.map((m) => m.id)).toEqual(b.messages.map((m) => m.id));
    const saved = await getAskConversationRepository().listMessages(
      input.userId,
      input.guildId,
      input.conversationId,
    );
    expect(saved).toHaveLength(2);
    expect(saved.map((m) => m.text)).toEqual(["Which launch date?", "Friday."]);
    expect(saved.every((m) => !("history" in m) && !("provenance" in m))).toBe(
      true,
    );
  });
  it("updates the shared conversation list after a completed durable answer", async () => {
    const store = getMockStore();
    const userId = store.user.id,
      guildId = store.userGuilds[0].id;
    const repo = getAskConversationRepository();
    const shared = (await repo.listConversations(userId, guildId)).find(
      (item) => item.visibility === "server",
    );
    expect(shared).toBeDefined();
    await persistCompletedAskRun({
      userId,
      guildId,
      conversationId: shared!.id,
      requestId: "shared-answer",
      question: "Follow up",
      createdAt: "2026-11-17T10:00:00.000Z",
      completedAt: "2026-11-17T10:00:02.000Z",
      result: { answer: "Updated shared answer" },
    });
    expect(
      (await repo.getSharedConversation(guildId, shared!.id))?.summary,
    ).toBe("Updated shared answer");
  });
  it("a delayed completed-share write cannot recreate a revoked share", async () => {
    const { repo, userId, guildId, shared } = await sharedConversationFixture();
    const oldShare = {
      pk: `GUILD#${guildId}`,
      sk: `SHARE#${shared.id}`,
      type: "share" as const,
      conversationId: shared.id,
      guildId,
      ownerUserId: userId,
      title: shared.title,
      summary: shared.summary,
      createdAt: shared.createdAt,
      updatedAt: shared.updatedAt,
      sharedAt: shared.sharedAt,
    };
    await setAskConversationVisibility({
      userId,
      guildId,
      conversationId: shared.id,
      visibility: "private",
    });
    await repo.writeCompletedShare(oldShare);
    expect(
      await repo.getSharedConversation(guildId, shared.id),
    ).toBeUndefined();
    await repo.writeSharedConversation(oldShare);
    expect(
      await getSharedConversationWithMessages(guildId, shared.id),
    ).toBeUndefined();
  });
  it("completion only updates answer fields even when a privacy edit races a newer completion timestamp", async () => {
    const { repo, userId, guildId, shared } = await sharedConversationFixture();
    const stale = {
      ...shared,
      summary: "Completed answer",
      updatedAt: "9999-01-01T00:00:00.000Z",
    };
    await setAskConversationVisibility({
      userId,
      guildId,
      conversationId: shared.id,
      visibility: "private",
    });
    await repo.writeCompletedConversation(userId, guildId, stale);
    expect(
      (await repo.getConversation(userId, guildId, shared.id))?.visibility,
    ).toBe("private");
  });
  it("rechecks newer conversation metadata when replaying an older allowed answer", async () => {
    const store = getMockStore();
    const userId = store.user.id;
    const guildId = store.userGuilds[0].id;
    const [olderSource, newerSource] =
      store.meetingHistoryByGuild.get(guildId) ?? [];
    if (!olderSource || !newerSource)
      throw new Error("Missing meeting fixtures");
    olderSource.additionalReaderIds = [userId];
    newerSource.additionalReaderIds = [userId];
    const olderRun = {
      userId,
      guildId,
      conversationId: "ordered",
      requestId: "old",
      question: "Question",
      createdAt: "2026-11-17T00:00:00.000Z",
      completedAt: "2026-11-17T00:00:02.000Z",
      result: {
        answer: "Old answer",
        sourceMeetingIds: [olderSource.channelId_timestamp],
      },
    };
    await persistCompletedAskRun(olderRun);
    await persistCompletedAskRun({
      ...olderRun,
      requestId: "new",
      completedAt: "2026-11-17T00:00:04.000Z",
      result: {
        answer: "New answer",
        sourceMeetingIds: [newerSource.channelId_timestamp],
      },
    });

    newerSource.restrictedUserIds = [];
    const restricted = await persistCompletedAskRun(olderRun);
    expect(restricted).toMatchObject({
      answer: "Old answer",
      conversation: { summary: "", title: "New question" },
    });
    expect(restricted.messages.at(-1)?.text).toBe("Old answer");
    expect(
      (
        await getAskConversationRepository().getConversation(
          userId,
          guildId,
          olderRun.conversationId,
        )
      )?.summary,
    ).toBe("New answer");

    delete newerSource.restrictedUserIds;
    await expect(persistCompletedAskRun(olderRun)).resolves.toMatchObject({
      answer: "Old answer",
      conversation: { summary: "New answer", title: "Question" },
    });
  });
});
