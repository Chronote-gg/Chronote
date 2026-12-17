import type { FeedbackRecord } from "../../src/types/db";
import { beforeEach, describe, expect, it } from "@jest/globals";
import { getFeedbackRepository } from "../../src/repositories/feedbackRepository";
import { resetMockStore } from "../../src/repositories/mockStore";
import { listFeedbackEntries } from "../../src/services/adminFeedbackService";

function askFeedback({
  messageId,
  rating,
  createdAt,
  userId = "u1",
  source = "web",
}: {
  messageId: string;
  rating: FeedbackRecord["rating"];
  createdAt: string;
  userId?: string;
  source?: FeedbackRecord["source"];
}): FeedbackRecord {
  const targetId = `conv-1#${messageId}`;
  return {
    pk: `TARGET#ask_answer#${targetId}`,
    sk: `USER#${userId}`,
    type: "feedback",
    targetType: "ask_answer",
    targetId,
    guildId: "g1",
    conversationId: "conv-1",
    messageId,
    rating,
    source,
    createdAt,
    updatedAt: createdAt,
    userId,
  };
}

async function seedFeedbackPages() {
  const repo = getFeedbackRepository();
  await repo.write(
    askFeedback({
      messageId: "msg-2",
      rating: "up",
      createdAt: "2025-01-04T00:00:00.000Z",
    }),
  );
  await repo.write(
    askFeedback({
      messageId: "msg-1",
      userId: "u2",
      rating: "down",
      createdAt: "2025-01-03T00:00:00.000Z",
    }),
  );
}

describe("listFeedbackEntries", () => {
  beforeEach(() => {
    resetMockStore();
  });

  it("filters by target type and rating", async () => {
    const repo = getFeedbackRepository();
    await repo.write({
      pk: "TARGET#meeting_summary#voice-1#2025-01-01T00:00:00.000Z",
      sk: "USER#u1",
      type: "feedback",
      targetType: "meeting_summary",
      targetId: "voice-1#2025-01-01T00:00:00.000Z",
      guildId: "g1",
      rating: "up",
      source: "web",
      createdAt: "2025-01-02T00:00:00.000Z",
      updatedAt: "2025-01-02T00:00:00.000Z",
      userId: "u1",
    });
    await repo.write(
      askFeedback({
        messageId: "msg-1",
        rating: "down",
        userId: "u2",
        source: "discord",
        createdAt: "2025-01-03T00:00:00.000Z",
      }),
    );

    const result = await listFeedbackEntries({
      targetType: "ask_answer",
      rating: "down",
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.targetType).toBe("ask_answer");
    expect(result.items[0]?.rating).toBe("down");
  });

  it("paginates with a cursor", async () => {
    await seedFeedbackPages();

    const firstPage = await listFeedbackEntries({
      targetType: "ask_answer",
      limit: 1,
    });

    expect(firstPage.items).toHaveLength(1);
    expect(firstPage.items[0]?.messageId).toBe("msg-2");
    expect(firstPage.nextCursor).toBe("2025-01-04T00:00:00.000Z");

    const secondPage = await listFeedbackEntries({
      targetType: "ask_answer",
      limit: 1,
      cursor: firstPage.nextCursor,
    });

    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.items[0]?.messageId).toBe("msg-1");
  });

  it("excludes the cursor timestamp when paginating", async () => {
    await seedFeedbackPages();

    const page = await listFeedbackEntries({
      targetType: "ask_answer",
      limit: 2,
      cursor: "2025-01-04T00:00:00.000Z",
    });

    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.messageId).toBe("msg-1");
  });

  it("fills a page when filters exclude early items", async () => {
    const repo = getFeedbackRepository();
    const records: Array<{
      messageId: string;
      createdAt: string;
      rating: "up" | "down";
    }> = [
      {
        messageId: "msg-6",
        createdAt: "2025-01-06T00:00:00.000Z",
        rating: "up",
      },
      {
        messageId: "msg-5",
        createdAt: "2025-01-05T00:00:00.000Z",
        rating: "down",
      },
      {
        messageId: "msg-4",
        createdAt: "2025-01-04T00:00:00.000Z",
        rating: "down",
      },
      {
        messageId: "msg-3",
        createdAt: "2025-01-03T00:00:00.000Z",
        rating: "down",
      },
      {
        messageId: "msg-2",
        createdAt: "2025-01-02T00:00:00.000Z",
        rating: "up",
      },
      {
        messageId: "msg-1",
        createdAt: "2025-01-01T00:00:00.000Z",
        rating: "up",
      },
    ];

    for (const record of records) {
      await repo.write(askFeedback(record));
    }

    const page = await listFeedbackEntries({
      targetType: "ask_answer",
      rating: "up",
      limit: 2,
    });

    expect(page.items).toHaveLength(2);
    expect(page.items[0]?.messageId).toBe("msg-6");
    expect(page.items[1]?.messageId).toBe("msg-2");
    expect(page.nextCursor).toBe("2025-01-02T00:00:00.000Z");
  });
});
