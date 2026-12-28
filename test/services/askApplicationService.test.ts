/** @jest-environment node */
import { CONFIG_KEYS } from "../../src/config/keys";
import { setConfigOverrideForScope } from "../../src/services/configOverridesService";
import { ALL_MEETINGS } from "../../src/types/ask";
import { currentMember } from "../../src/testSupport/meetingReader";
import { readGuildPrincipal } from "../../src/services/guildHistoryAuthorityService";
jest.mock("../../src/services/guildHistoryAuthorityService", () => ({
  readGuildPrincipal: jest.fn(),
}));
import {
  startAskApplicationRun,
  getAskApplicationRunByRequest,
  getAskApplicationRun,
  stopAskApplicationRun,
} from "../../src/services/askApplicationService";
import { answerQuestionService } from "../../src/services/askService";
import { getMockStore, resetMockStore } from "../../src/repositories/mockStore";
import { getAskConversationRepository } from "../../src/repositories/askConversationRepository";
import { config } from "../../src/services/configService";
import type { AskRequest } from "../../src/services/askService";
jest.mock("../../src/services/askService", () => ({
  answerQuestionService: jest.fn(),
}));

beforeEach(() => {
  config.ask.agentEnabled = true;
  config.mock.enabled = true;
  resetMockStore();
  jest.mocked(readGuildPrincipal).mockResolvedValue(currentMember());
});

test("accepted retry uses the original run and projects only the completed safe answer", async () => {
  const store = getMockStore();
  const input = {
    userId: store.user.id,
    guildId: store.userGuilds[0].id,
    conversationId: "app-run",
    requestId: "send-a",
    question: "What changed?",
  };
  (answerQuestionService as jest.Mock).mockResolvedValue({
    answer: "Notes changed.",
    citations: [],
    sourceMeetingIds: [],
    history: [{ role: "user", content: "PRIVATE_TOOL_MARKER" }],
    provenance: { evidence: [], loadedMeetings: [] },
  });
  const accepted = await startAskApplicationRun(input);
  let result = await getAskApplicationRun({ ...input, runId: accepted.runId });
  for (
    let n = 0;
    n < 20 && (result.status === "running" || result.status === "queued");
    n++
  ) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    result = await getAskApplicationRun({ ...input, runId: accepted.runId });
  }
  expect(result.status).toBe("completed");
  expect(result.result?.messages.map((m) => m.text)).toEqual([
    "What changed?",
    "Notes changed.",
  ]);
  expect(JSON.stringify(result)).not.toContain("PRIVATE_TOOL_MARKER");
  expect((await startAskApplicationRun(input)).runId).toBe(accepted.runId);
  expect(answerQuestionService).toHaveBeenCalledTimes(1);
  expect((await getAskApplicationRunByRequest(input))?.runId).toBe(
    accepted.runId,
  );
  expect(
    await getAskApplicationRunByRequest({ ...input, userId: "another-user" }),
  ).toBeNull();
});

it("projects a completed run after the browser stops reading", async () => {
  const store = getMockStore();
  const input = {
    userId: store.user.id,
    guildId: store.userGuilds[0].id,
    conversationId: "detached-app-run",
    requestId: "detached-send",
    question: "What changed while I was away?",
  };
  let complete!: (result: unknown) => void;
  (answerQuestionService as jest.Mock).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const accepted = await startAskApplicationRun(input);
  for (let n = 0; n < 30; n++) await Promise.resolve();
  complete({
    answer: "The answer is saved.",
    citations: [],
    sourceMeetingIds: [],
    history: [],
    provenance: { evidence: [], loadedMeetings: [] },
  });
  for (let n = 0; n < 100; n++) await Promise.resolve();
  const { listAskConversations, getAskConversationWithMessages } =
    await import("../../src/services/askConversationService");
  expect(
    (await listAskConversations(input.userId, input.guildId)).map(
      (conversation) => conversation.id,
    ),
  ).toContain(input.conversationId);
  const saved = await getAskConversationWithMessages(
    input.userId,
    input.guildId,
    input.conversationId,
  );
  expect(saved?.messages.map((message) => message.text)).toEqual([
    input.question,
    "The answer is saved.",
  ]);
  const ids = saved?.messages.map((message) => message.id);
  await getAskApplicationRun({ ...input, runId: accepted.runId });
  await getAskApplicationRun({ ...input, runId: accepted.runId });
  expect(
    (
      await getAskConversationWithMessages(
        input.userId,
        input.guildId,
        input.conversationId,
      )
    )?.messages.map((message) => message.id),
  ).toEqual(ids);
});

it("rechecks all running text sources before replaying a saved delta", async () => {
  const store = getMockStore();
  const guildId = store.userGuilds[0].id;
  const row = store.meetingHistoryByGuild.get(guildId)?.[0];
  if (!row) throw new Error("Missing meeting fixture");
  row.additionalReaderIds = [store.user.id];
  const input = {
    userId: store.user.id,
    guildId,
    conversationId: "live-access",
    requestId: "stream",
    question: "What did the meeting decide?",
  };
  (answerQuestionService as jest.Mock).mockImplementationOnce(
    (request: AskRequest) => {
      request.onStreamSources?.([
        { serverId: guildId, id: row.channelId_timestamp },
      ]);
      request.onTextDelta?.("A meeting detail.");
      return new Promise((_resolve, reject) => {
        request.signal?.addEventListener(
          "abort",
          () => reject(request.signal?.reason),
          { once: true },
        );
      });
    },
  );
  const started = await startAskApplicationRun(input);
  const run = { ...input, runId: started.runId };
  try {
    let snapshot = started;
    for (let n = 0; n < 60 && !snapshot.text; n++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      snapshot = await getAskApplicationRun(run);
    }
    expect(snapshot).toMatchObject({
      status: "running",
      text: "A meeting detail.",
    });
    expect(snapshot).not.toHaveProperty("streamSources");
    row.restrictedUserIds = [];
    await expect(getAskApplicationRun(run)).resolves.toMatchObject({
      status: "running",
      text: "",
    });
    jest
      .mocked(readGuildPrincipal)
      .mockResolvedValueOnce(currentMember("guild_administrator"));
    await expect(getAskApplicationRun(run)).resolves.toMatchObject({
      text: "A meeting detail.",
    });
    row.restrictedUserIds = [input.userId];
    await expect(getAskApplicationRun(run)).resolves.toMatchObject({
      text: "A meeting detail.",
    });
    await expect(stopAskApplicationRun(run)).resolves.toMatchObject({
      status: "stopped",
      text: "A meeting detail.",
    });
    row.restrictedUserIds = [];
    await expect(getAskApplicationRun(run)).resolves.toMatchObject({
      status: "stopped",
      text: "",
    });
  } finally {
    await stopAskApplicationRun(run);
  }
});

it("withholds a completed run whose source is restricted during persistence", async () => {
  const store = getMockStore();
  const guildId = store.userGuilds[0].id;
  const row = store.meetingHistoryByGuild.get(guildId)![0];
  row.additionalReaderIds = [store.user.id];
  const input = {
    userId: store.user.id,
    guildId,
    conversationId: "revoke-during-projection",
    requestId: "send",
    question: "What was decided?",
  };
  jest.mocked(answerQuestionService).mockResolvedValueOnce({
    answer: "Private decision",
    sourceMeetingIds: [row.channelId_timestamp],
  });
  const accepted = await startAskApplicationRun(input);
  const run = { ...input, runId: accepted.runId };
  let completed = await getAskApplicationRun(run);
  for (let n = 0; n < 20 && completed.status !== "completed"; n++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    completed = await getAskApplicationRun(run);
  }
  expect(completed.result?.answer).toBe("Private decision");

  const repository = getAskConversationRepository();
  const write = repository.writeCompletedConversation.bind(repository);
  const hook = jest
    .spyOn(repository, "writeCompletedConversation")
    .mockImplementationOnce(async (...args) => {
      await write(...args);
      row.restrictedUserIds = [];
    });
  try {
    const projection = await getAskApplicationRun(run);
    expect(hook).toHaveBeenCalledTimes(1);
    expect(projection).toMatchObject({ status: "failed", text: "" });
    expect(projection.result).toBeUndefined();
    expect(JSON.stringify(projection)).not.toContain("Private decision");
  } finally {
    hook.mockRestore();
  }
});

it("rechecks uncited account evidence on replay and hides the saved chat after a server disables Ask", async () => {
  const { user, userGuilds, meetingHistoryByGuild } = getMockStore();
  const [first, second] = userGuilds;
  const source = meetingHistoryByGuild.get(first.id)![0];
  source.additionalReaderIds = [user.id];
  meetingHistoryByGuild.set(second.id, [{ ...source, guildId: second.id }]);
  const sources = [first, second].map((guild) => ({
    serverId: guild.id,
    id: source.channelId_timestamp,
  }));
  const setPolicy = (guildId: string, enabled: boolean) =>
    setConfigOverrideForScope(
      { scope: "server", guildId },
      CONFIG_KEYS.ask.membersEnabled,
      enabled,
      "manager",
    );
  await setPolicy(first.id, true);
  await setPolicy(second.id, true);
  const input = {
    userId: user.id,
    guildId: ALL_MEETINGS,
    conversationId: "two-sources",
    requestId: "send",
    question: "Compare these meetings",
  };
  jest.mocked(answerQuestionService).mockResolvedValueOnce({
    answer: 'Both sources <chronote:cite index="1"/>',
    citations: [
      { serverId: first.id, index: 1, meetingId: source.channelId_timestamp },
    ],
    sourceMeetingIds: [source.channelId_timestamp],
    sourceMeetings: sources,
  });
  const accepted = await startAskApplicationRun(input);
  const run = { ...input, runId: accepted.runId };
  const { listAskConversations, getAskConversationWithMessages } =
    await import("../../src/services/askConversationService");
  const read = () =>
    getAskConversationWithMessages(
      input.userId,
      input.guildId,
      input.conversationId,
    );
  let current = accepted;
  for (
    let attempt = 0;
    attempt < 30 && current.status !== "completed";
    attempt++
  ) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    current = await getAskApplicationRun(run);
  }
  expect(current.result?.answer).toContain(
    "/portal/meetings/" + first.id + "/",
  );
  expect((await read())?.messages[1].sourceMeetings).toEqual(sources);
  await setPolicy(second.id, false);
  await expect(getAskApplicationRun(run)).resolves.toMatchObject({
    status: "failed",
    text: "",
    result: undefined,
  });
  await expect(read()).resolves.toBeUndefined();
  expect(
    (await listAskConversations(input.userId, input.guildId)).map(
      (item) => item.id,
    ),
  ).not.toContain(input.conversationId);
  await setPolicy(second.id, true);
  expect((await read())?.conversation.visibility).toBe("private");
  meetingHistoryByGuild.set(second.id, []);
  await expect(read()).resolves.toBeUndefined();
});
