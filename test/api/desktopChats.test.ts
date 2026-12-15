/** @jest-environment node */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { randomUUID } from "node:crypto";
import {
  getAskConversationRepository,
  reviewedChatWrite,
} from "../../src/repositories/askConversationRepository";
import { getFeedbackRepository } from "../../src/repositories/feedbackRepository";
import { getAskRunRepository } from "../../src/repositories/askRunRepository";
import {
  setAskConversationVisibility,
  getSharedConversationWithMessages,
} from "../../src/services/askConversationService";
import * as settings from "../../src/services/askSettings";
import * as provider from "../../src/services/askService";
import {
  accountId,
  guild,
  guildFixture,
  useActions,
} from "../fixtures/desktopActions";
import type { AskConversation } from "../../src/types/ask";

describe("Managing saved Ask chats in Desktop", () => {
  const { approve, post } = useActions();
  const { serverId } = guild;
  const conversationId = "test-chat";
  const updatedAt = "2026-01-01T00:00:00.000Z";
  const original: AskConversation = {
    id: conversationId,
    createdAt: updatedAt,
    updatedAt,
    title: "Planning",
    summary: "Example schedule",
    visibility: "private",
  };
  const ref = { serverId, conversationId, updatedAt };
  const command = {
    ...ref,
    kind: "shareChat",
    visibility: "server",
    acknowledgePublic: false,
  };
  const config = {
    askMembersEnabled: true,
    searchEnabled: true,
    agentEnabled: true,
    askSharingPolicy: "server",
  } as const;
  let token: string;
  const read = (kind: string) => post("ask", { serverId, kind }, token);
  const share = (overrides: object = {}) =>
    post("chats", { ...command, ...overrides }, token);
  const change = (action: object) => post("ask", { ...ref, ...action }, token);
  const repo = () => getAskConversationRepository();
  async function seed(owner = accountId) {
    await repo().writeConversation(owner, serverId, original);
    await repo().writeMessage(owner, serverId, conversationId, {
      id: "answer",
      text: "The agenda is ready.",
      role: "chronote",
      createdAt: updatedAt,
      sourceMeetingIds: [guild.id],
    });
  }
  beforeEach(async () => {
    guildFixture();
    jest.spyOn(settings, "resolveAskSettings").mockResolvedValue(config);
    token = await approve("meetings:read ask:write ask_shares:write");
  });
  const feedback = {
    kind: "feedback",
    serverId,
    conversationId,
    messageId: "answer",
    rating: "down",
    comment: "  Check the date.  ",
  };
  const ratings = () =>
    getFeedbackRepository().listByTargetType({ targetType: "ask_answer" });
  test("records only the chosen answer and rating for the signed-in account, without returning the feedback record", async () => {
    await seed();
    const grant = await approve("meetings:read ask:write");
    const response = await post("ask", feedback, grant);
    expect(await response.json()).toEqual({ saved: true });
    expect(await ratings()).toMatchObject([
      {
        source: "desktop",
        userId: accountId,
        conversationId,
        messageId: "answer",
        rating: "down",
        comment: "Check the date.",
      },
    ]);
    expect(
      await (
        await post("ask", { ...feedback, rating: "up", comment: "" }, grant)
      ).json(),
    ).toEqual({ saved: true });
    expect(await ratings()).toMatchObject([
      { rating: "up", comment: undefined },
    ]);
  });
  test("rejects feedback on a question, another person's chat, an archived conversation or an inaccessible source", async () => {
    await seed("someone-else");
    const rate = (overrides: object = {}) =>
      post("ask", { ...feedback, ...overrides }, token);
    expect((await rate()).status).toBe(404);
    await seed();
    await repo().writeMessage(accountId, serverId, conversationId, {
      id: "own-question",
      text: "Has the agenda changed?",
      role: "user",
      createdAt: updatedAt,
    });
    expect((await rate({ messageId: "own-question" })).status).toBe(404);
    expect((await rate({ comment: "z".repeat(1001) })).status).toBe(400);
    expect((await rate({ userId: "someone-else" })).status).toBe(400);
    expect((await rate({ rating: "sideways" })).status).toBe(400);
    await repo().writeConversation(accountId, serverId, {
      ...original,
      archivedAt: updatedAt,
    });
    expect((await rate()).status).toBe(404);
    await seed();
    guildFixture().restrictedUserIds = ["someone-else"];
    expect((await rate()).status).toBe(404);
    expect(await ratings()).toEqual([]);
  });
  test("each of the three grants is necessary to change chat visibility", async () => {
    await seed();
    for (const scopes of [
      "meetings:read ask:write meeting_shares:write",
      "ask:write ask_shares:write",
      "meetings:read ask_shares:write",
    ]) {
      expect((await post("chats", command, await approve(scopes))).status).toBe(
        403,
      );
    }
    expect(
      (await post("chats", { ...command, ownerUserId: "other" }, token)).status,
    ).toBe(400);
    expect((await share({ conversationId: "unknown" })).status).toBe(404);
    expect(await repo().listSharedConversations(serverId)).toEqual([]);
  });
  test("publication needs an explicit audience and can always be revoked after a policy change", async () => {
    await seed();
    expect(
      (await share({ visibility: "public", acknowledgePublic: true })).status,
    ).toBe(403);
    jest
      .mocked(settings.resolveAskSettings)
      .mockResolvedValue({ ...config, askSharingPolicy: "public" });
    expect((await share({ visibility: "public" })).status).toBe(400);
    const shared = await (
      await share({ visibility: "public", acknowledgePublic: true })
    ).json();
    expect(shared.visibility).toBe("public");
    expect(
      (await getSharedConversationWithMessages(serverId, conversationId))
        ?.messages[0]?.text,
    ).toBe("The agenda is ready.");
    expect((await share()).status).toBe(409);
    expect(
      (
        await change({
          kind: "rename",
          title: "Changed",
          updatedAt: shared.updatedAt,
        })
      ).status,
    ).toBe(403);
    jest
      .mocked(settings.resolveAskSettings)
      .mockResolvedValue({ ...config, askSharingPolicy: "off" });
    expect((await read("shared")).status).toBe(403);
    expect(
      await (
        await share({ visibility: "private", updatedAt: shared.updatedAt })
      ).json(),
    ).toMatchObject({ visibility: "private" });
    expect(
      await getSharedConversationWithMessages(serverId, conversationId),
    ).toBeUndefined();
  });
  test("private titles, archive and restore use the current revision", async () => {
    await seed();
    expect((await change({ kind: "rename", title: "   " })).status).toBe(400);
    const renamed = await (
      await change({ kind: "rename", title: "  Schedule  " })
    ).json();
    expect(renamed.title).toBe("Schedule");
    expect((await change({ kind: "archive", archived: true })).status).toBe(
      409,
    );
    const archived = await (
      await change({
        kind: "archive",
        archived: true,
        updatedAt: renamed.updatedAt,
      })
    ).json();
    expect(archived.archived).toBe(true);
    expect((await share({ updatedAt: archived.updatedAt })).status).toBe(403);
    expect(
      await (
        await change({
          kind: "archive",
          archived: false,
          updatedAt: archived.updatedAt,
        })
      ).json(),
    ).toMatchObject({ archived: false, title: "Schedule" });
    expect(await (await read("list")).json()).toMatchObject({
      policy: "server",
      threads: [{ title: "Schedule", visibility: "private" }],
    });
  });
  test("a member can read a shared chat while its owner keeps control", async () => {
    const owner = "another-owner";
    await seed(owner);
    await setAskConversationVisibility({
      userId: owner,
      guildId: serverId,
      conversationId,
      visibility: "server",
    });
    const rows = await (await read("shared")).json();
    expect(rows).toEqual([
      { id: conversationId, title: "Planning", updatedAt: expect.any(String) },
    ]);
    const request = { kind: "readShared", serverId, conversationId };
    expect(await (await post("ask", request, token)).json()).toMatchObject({
      messages: [{ text: "The agenda is ready.", createdAt: updatedAt }],
    });
    expect(
      (await post("ask", { ...request, kind: "thread" }, token)).status,
    ).toBe(404);
    expect((await post("ask", feedback, token)).status).toBe(404);
    expect(await ratings()).toEqual([]);
    expect((await share()).status).toBe(404);
    expect((await change({ kind: "archive", archived: true })).status).toBe(
      404,
    );
    await setAskConversationVisibility({
      userId: owner,
      guildId: serverId,
      conversationId,
      visibility: "private",
    });
    expect((await post("ask", request, token)).status).toBe(404);
  });
  test("a restricted source stays private even for a reader who can open it", async () => {
    await seed();
    guildFixture({ restrictedUserIds: [accountId] });
    expect((await share()).status).toBe(404);
    expect(await repo().listSharedConversations(serverId)).toEqual([]);
  });
  test("changing visibility during a reply is refused without repeating the question", async () => {
    await seed();
    const reply = jest
      .spyOn(provider, "answerQuestionService")
      .mockImplementation(async ({ signal }) => {
        await new Promise<void>((resolve) =>
          signal?.addEventListener("abort", () => resolve(), { once: true }),
        );
        return { answer: "stopped" };
      });
    const address = { serverId, conversationId, requestId: randomUUID() };
    await post(
      "ask",
      {
        ...address,
        kind: "start",
        question: "How?",
        contextMeetingIds: [],
        continuation: true,
      },
      token,
    );
    try {
      expect(
        await getAskRunRepository().getActive({
          guildId: serverId,
          userId: accountId,
          conversationId,
        }),
      ).toBeDefined();
      expect((await share()).status).toBe(409);
    } finally {
      await post("ask", { ...address, kind: "stop" }, token);
    }
    expect(reply).toHaveBeenCalledTimes(1);
  });
  test("the owner row and link change together, or neither changes on a stale review", async () => {
    await seed();
    const stale = {
      userId: accountId,
      guildId: serverId,
      previous: original,
      updated: { ...original, title: "Out of date" },
    };
    const first = await (await share()).json();
    expect(first.visibility).toBe("server");
    expect(await repo().saveReviewedChat(stale)).toBe(false);
    expect(
      (await repo().getConversation(accountId, serverId, conversationId))
        ?.visibility,
    ).toBe("server");
    const transaction = reviewedChatWrite({
      ...stale,
      previous: { ...original, visibility: "server" },
    }).input.TransactItems;
    expect(transaction).toHaveLength(2);
    expect(transaction?.[0].Put?.ConditionExpression).toContain(
      "updatedAt = :seen",
    );
    expect(transaction?.[1].Delete?.ConditionExpression).toContain(
      "ownerUserId = :user",
    );
    expect(reviewedChatWrite(stale).input.TransactItems).toHaveLength(1);
  });
});
