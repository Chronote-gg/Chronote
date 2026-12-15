/** @jest-environment node */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { getAskConversationRepository } from "../../src/repositories/askConversationRepository";
import * as application from "../../src/services/askApplicationService";
import * as provider from "../../src/services/askService";
import * as config from "../../src/services/askSettings";
import * as manager from "../../src/services/guildAccessService";
import * as sessions from "../../src/services/discordCacheService";
import {
  guild,
  personal,
  accountId,
  guildFixture,
  useAction,
} from "../fixtures/desktopActions";

describe("Desktop Ask", () => {
  const ask = useAction("ask", "ask:write");
  const settings = {
    askMembersEnabled: true,
    agentEnabled: true,
    searchEnabled: true,
    askSharingPolicy: "server",
  } as const;
  const { serverId } = guild;
  const list = { kind: "list", serverId };
  const id = () => ({
    conversationId: randomUUID(),
    serverId,
    requestId: randomUUID(),
  });
  const start = () => ({
    kind: "start",
    ...id(),
    question: "How did we decide?",
    continuation: false,
    contextMeetingIds: [],
    timezone: "UTC",
  });
  beforeEach(() => {
    guildFixture();
    jest.spyOn(config, "resolveAskSettings").mockResolvedValue(settings);
  });
  async function finish(input: ReturnType<typeof id>) {
    const { conversationId, serverId, requestId } = input;
    for (let i = 0; i < 50; i++) {
      const result = await (
        await ask({ kind: "status", conversationId, serverId, requestId })
      ).json();
      if (!["queued", "running"].includes(result.status)) return result;
      await delay(20);
    }
    throw Error("Ask run did not finish");
  }
  test("attaches an accessible meeting, streams through the real run service and reopens saved replies", async () => {
    const row = guildFixture();
    const reply = jest
      .spyOn(provider, "answerQuestionService")
      .mockResolvedValue({
        answer: "At noon.",
        sourceMeetingIds: [guild.id],
        citations: [{ meetingId: guild.id, index: 1 }],
      });
    const question = { ...start(), contextMeetingIds: [guild.id, guild.id] };
    expect(await (await ask({ kind: "settings", serverId })).json()).toEqual({
      agent: true,
      policy: "server",
    });
    expect(await (await ask(list)).json()).toMatchObject({
      agent: true,
      threads: [],
    });
    expect(await (await ask(question)).json()).toMatchObject({
      status: "queued",
    });
    const result = await finish(question);
    expect(result).toMatchObject({
      status: "completed",
      messages: [
        { role: "user", text: question.question },
        { role: "chronote", citations: [{ meetingId: guild.id, index: 1 }] },
      ],
    });
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({
        viewerUserId: accountId,
        guildId: serverId,
        contextMeetingIds: [guild.id],
      }),
    );
    const { conversationId } = question;
    const thread = { kind: "thread", serverId, conversationId };
    expect(
      await (await ask({ kind: "settings", serverId, conversationId })).json(),
    ).toMatchObject({ current: result.conversation });
    expect(await (await ask(thread)).json()).toEqual({
      conversation: result.conversation,
      messages: result.messages,
    });
    expect(await (await ask(list)).json()).toMatchObject({
      threads: [{ id: conversationId, title: question.question }],
    });
    expect((await ask({ ...start(), conversationId })).status).toBe(409);
    const next = { ...start(), conversationId, continuation: true };
    await ask(next);
    expect((await finish(next)).status).toEqual("completed");
    expect((await (await ask(thread)).json()).messages).toHaveLength(4);
    row.restrictedUserIds = ["another"];
    expect((await ask(thread)).status).toBe(404);
    expect(await (await ask(list)).json()).toMatchObject({ threads: [] });
    expect((await ask({ ...next, requestId: randomUUID() })).status).toBe(404);
    expect(reply).toHaveBeenCalledTimes(2);
  });
  test("an unconfirmed start returns no provider details and only attempts one question", async () => {
    const launch = jest
      .spyOn(application, "startAskApplicationRun")
      .mockRejectedValue(new Error("Internal provider detail"));
    const response = await ask(start());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "action_unconfirmed" });
    expect(launch).toHaveBeenCalledTimes(1);
  });
  test("stop is scoped to the originating request and does not save a partial response", async () => {
    const providerCall = jest
      .spyOn(provider, "answerQuestionService")
      .mockImplementation(async ({ signal }) => {
        if (!signal) throw Error("missing abort");
        await delay(3500, null, { signal });
        return { answer: "should not be saved" };
      });
    const question = start();
    const { conversationId, requestId } = question;
    await ask(question);
    const sameThread = { ...start(), conversationId };
    expect((await ask(sameThread)).status).toBe(409);
    expect((await ask({ ...id(), kind: "status" })).status).toBe(404);
    const stop = await ask({
      kind: "stop",
      serverId,
      conversationId,
      requestId,
    });
    expect(await stop.json()).toMatchObject({ status: "stopped" });
    expect((await finish(question)).status).toBe("stopped");
    expect(providerCall).toHaveBeenCalledTimes(1);
    expect(await (await ask(list)).json()).toMatchObject({ threads: [] });
  });
  test("respects manager-only servers and keeps shared threads read-only without streaming", async () => {
    const manage = jest
      .spyOn(manager, "ensureManageGuildWithBotFresh")
      .mockResolvedValue(false);
    jest.mocked(config.resolveAskSettings).mockResolvedValue({
      ...settings,
      agentEnabled: false,
      askMembersEnabled: false,
    });
    expect((await ask(list)).status).toBe(403);
    manage.mockResolvedValue(true);
    expect(await (await ask(list)).json()).toMatchObject({
      agent: false,
      threads: [],
    });
    const question = start();
    const answer = await (await ask(question)).json();
    expect(answer).toMatchObject({
      status: "completed",
      messages: [{ role: "user" }, { role: "chronote" }],
    });
    const repo = getAskConversationRepository();
    const { conversationId } = question;
    const record = await repo.getConversation(
      accountId,
      serverId,
      conversationId,
    );
    if (!record) throw Error("No saved reply");
    await repo.writeConversation(accountId, serverId, {
      ...record,
      visibility: "public",
    });
    expect(
      await (await ask({ kind: "thread", serverId, conversationId })).json(),
    ).toMatchObject({ conversation: { visibility: "public" } });
    expect(
      (await ask({ ...start(), conversationId, continuation: true })).status,
    ).toBe(404);
    expect(await (await ask(list)).json()).toMatchObject({
      threads: [{ visibility: "public" }],
    });
  });
  test("a meeting that is still recording, processing or no longer accessible cannot be attached", async () => {
    const model = jest.spyOn(provider, "answerQuestionService");
    const attach = () => ask({ ...start(), contextMeetingIds: [guild.id] });
    guildFixture({ status: "in_progress" });
    expect((await attach()).status).toBe(404);
    guildFixture({ status: "processing" });
    expect((await attach()).status).toBe(404);
    guildFixture({ restrictedUserIds: ["other"] });
    expect((await attach()).status).toBe(404);
    guildFixture({ ownershipScope: "personal", ownerUserId: accountId });
    expect((await attach()).status).toBe(404);
    expect(model).not.toHaveBeenCalled();
  });
  test("unavailable sources, invalid time zones and personal scopes never reach the model", async () => {
    const model = jest.spyOn(provider, "answerQuestionService");
    expect((await ask({ ...list, serverId: personal.serverId })).status).toBe(
      403,
    );
    expect((await ask({ ...start(), timezone: "nonsense" })).status).toBe(400);
    expect(
      (await ask({ ...start(), contextMeetingIds: Array(4).fill(guild.id) }))
        .status,
    ).toBe(400);
    expect(
      (await ask({ ...start(), contextMeetingIds: ["missing#date"] })).status,
    ).toBe(404);
    jest
      .mocked(sessions.getGuildMemberCached)
      .mockRejectedValueOnce(new Error("private API details"));
    const unavailable = await ask(list);
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: "action_unconfirmed" });
    expect(model).not.toHaveBeenCalled();
  });
});
