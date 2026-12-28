/** @jest-environment node */
import { ALL_MEETINGS } from "../../src/types/ask";
import * as askAccess from "../../src/services/askAccessService";
import { answerQuestionService } from "../../src/services/askService";
import { executeAskAgent } from "../../src/services/askAgentService";
import { config } from "../../src/services/configService";
import { answerLegacyAskQuestion } from "../../src/services/legacyAskService";
jest.mock("../../src/services/legacyAskService", () => ({
  answerLegacyAskQuestion: jest.fn(),
}));
jest.mock("../../src/services/askAgentService", () => ({
  executeAskAgent: jest.fn(),
}));

test("mock replies preserve the submitted question without calling either live answer path", async () => {
  config.mock.enabled = true;
  jest.mocked(executeAskAgent).mockClear();
  jest.mocked(answerLegacyAskQuestion).mockClear();
  const result = await answerQuestionService({
    guildId: "g",
    channelId: "v",
    question: "Summarize the last session.",
    viewerUserId: "user",
  });
  expect(result).toEqual({
    answer: 'Mock answer for "Summarize the last session.".',
    citations: [],
    sourceMeetingIds: [],
  });
  expect(executeAskAgent).not.toHaveBeenCalled();
  expect(answerLegacyAskQuestion).not.toHaveBeenCalled();
});

test("keeps notes-only Ask available while the full-library agent is disabled", async () => {
  config.mock.enabled = false;
  config.ask.agentEnabled = false;
  (answerLegacyAskQuestion as jest.Mock).mockResolvedValue({
    answer: "Recent-history fallback: Answer",
    citations: [],
    sourceMeetingIds: [],
  });
  const request = {
    guildId: "g",
    channelId: "v",
    question: "Decision?",
    viewerUserId: "user",
    contextMeetingIds: ["older"],
  };
  expect(await answerQuestionService(request)).toMatchObject({
    answer: "Recent-history fallback: Answer",
  });
  expect(answerLegacyAskQuestion).toHaveBeenCalledWith(request);
  expect(executeAskAgent).not.toHaveBeenCalled();
});
test("requires a bound acting user before retrieving any meeting data", async () => {
  await expect(
    answerQuestionService({
      guildId: "g",
      channelId: "v",
      question: "Find notes",
    }),
  ).rejects.toThrow("signed-in");
  expect(executeAskAgent).not.toHaveBeenCalled();
});
test("passes scope and explicitly selected canonical context to the same agent used by portal", async () => {
  config.mock.enabled = false;
  config.ask.agentEnabled = true;
  (executeAskAgent as jest.Mock).mockResolvedValue({
    answer: "Answer",
    citations: [],
    sourceMeetingIds: [],
    history: [],
    provenance: { evidence: [], loadedMeetings: [] },
  });
  const result = await answerQuestionService({
    guildId: "g",
    channelId: "v",
    question: "Find older decisions",
    viewerUserId: "user",
    scope: "channel",
    contextMeetingIds: ["v#2020-01-01T00:00:00.000Z"],
  });
  expect(result.answer).toBe("Answer");
  expect(executeAskAgent).toHaveBeenLastCalledWith(
    expect.objectContaining({
      principal: { userId: "user", serverIds: ["g"], forAsk: true },
      scope: "channel",
      channelId: "v",
      selectedMeetings: [{ serverId: "g", id: "v#2020-01-01T00:00:00.000Z" }],
    }),
  );
});

test("account Ask passes all eligible sources and selected personal context to a single agent", async () => {
  config.mock.enabled = false;
  config.ask.agentEnabled = true;
  const principal = {
    userId: "user",
    serverIds: ["first", "second"],
    scope: { kind: "all" as const },
    forAsk: true,
  };
  const selected = { serverId: "personal:user", id: "session" };
  const identity = jest
    .spyOn(askAccess, "resolveAskPrincipal")
    .mockResolvedValueOnce(principal);
  jest.mocked(executeAskAgent).mockClear();
  try {
    await answerQuestionService({
      guildId: ALL_MEETINGS,
      channelId: "",
      viewerUserId: "user",
      question: "Compare the decisions",
      contextMeetingIds: [selected],
    });
    expect(identity).toHaveBeenCalledWith("user", ALL_MEETINGS);
    expect(executeAskAgent).toHaveBeenCalledTimes(1);
    expect(executeAskAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        principal,
        guildId: undefined,
        selectedMeetings: [selected],
      }),
    );
  } finally {
    identity.mockRestore();
  }
});
