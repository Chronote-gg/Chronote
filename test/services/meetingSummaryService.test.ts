import { afterEach, expect, jest, test } from "@jest/globals";
import { completedTextResponse } from "../../src/testSupport/openaiResponse";

function mockResponsesClient(createResponse: () => unknown) {
  jest.doMock("openai", () => ({
    __esModule: true,
    default: jest.fn().mockImplementation(() => ({
      responses: { create: createResponse },
    })),
  }));
}

afterEach(() => {
  jest.resetModules();
  jest.dontMock("openai");
});

test("parseMeetingSummaryResponse trims summaries", async () => {
  const { parseMeetingSummaryResponse } =
    await import("../../src/services/meetingSummaryService");
  const parsed = parseMeetingSummaryResponse(
    '{"summarySentence":"  A short summary.  ","summaryLabel":"  Weekly sync "}',
  );
  expect(parsed).toEqual({
    summarySentence: "A short summary.",
    summaryLabel: "Weekly sync",
  });
});

test("parseMeetingSummaryResponse returns undefined on empty input", async () => {
  const { parseMeetingSummaryResponse } =
    await import("../../src/services/meetingSummaryService");
  const parsed = parseMeetingSummaryResponse(" ");
  expect(parsed).toBeUndefined();
});

test("parseMeetingSummaryResponse drops invalid summaries", async () => {
  const { parseMeetingSummaryResponse } =
    await import("../../src/services/meetingSummaryService");
  const parsed = parseMeetingSummaryResponse(
    '{"summarySentence":"First sentence. Second sentence.","summaryLabel":"Too many words in this label"}',
  );
  expect(parsed).toEqual({
    summarySentence: "First sentence. Second sentence.",
    summaryLabel: undefined,
  });
});

test("parseMeetingSummaryResponse keeps full text when multiple sentences are returned", async () => {
  const { parseMeetingSummaryResponse } =
    await import("../../src/services/meetingSummaryService");
  const parsed = parseMeetingSummaryResponse(
    '{"summarySentence":"First sentence. Second sentence! Third?","summaryLabel":"Weekly sync"}',
  );
  expect(parsed).toEqual({
    summarySentence: "First sentence. Second sentence! Third?",
    summaryLabel: "Weekly sync",
  });
});

test("parseMeetingSummaryResponse avoids splitting on abbreviations", async () => {
  const { parseMeetingSummaryResponse } =
    await import("../../src/services/meetingSummaryService");
  const parsed = parseMeetingSummaryResponse(
    '{"summarySentence":"Dr. Smith reviewed version 3.14 changes. Next steps soon.","summaryLabel":"Weekly sync"}',
  );
  expect(parsed).toEqual({
    summarySentence:
      "Dr. Smith reviewed version 3.14 changes. Next steps soon.",
    summaryLabel: "Weekly sync",
  });
});

test("parseMeetingSummaryResponse keeps decimals intact", async () => {
  const { parseMeetingSummaryResponse } =
    await import("../../src/services/meetingSummaryService");
  const parsed = parseMeetingSummaryResponse(
    '{"summarySentence":"Version 3.14 was released. Next steps soon.","summaryLabel":"Weekly sync"}',
  );
  expect(parsed).toEqual({
    summarySentence: "Version 3.14 was released. Next steps soon.",
    summaryLabel: "Weekly sync",
  });
});

test("parseMeetingSummaryResponse keeps valid sentence when label is invalid", async () => {
  const { parseMeetingSummaryResponse } =
    await import("../../src/services/meetingSummaryService");
  const parsed = parseMeetingSummaryResponse(
    '{"summarySentence":"A single sentence.","summaryLabel":"Weekly sync!"}',
  );
  expect(parsed).toEqual({
    summarySentence: "A single sentence.",
    summaryLabel: undefined,
  });
});

test("generateMeetingSummaries builds prompts and parses response", async () => {
  const mockCreate = jest.fn().mockResolvedValue({
    ...completedTextResponse(
      '{"summarySentence":"One sentence.","summaryLabel":"Weekly sync"}',
    ),
    model: "returned-summary-version",
  });
  const mockGetLangfuseChatPrompt = jest
    .fn()
    .mockImplementation(({ variables }) => ({
      messages: [
        { role: "system", content: "You are a helpful assistant." },
        {
          role: "user",
          content: [
            `Today is ${variables?.todayLabel ?? ""}.`,
            `Server: ${variables?.serverName ?? ""}`,
            `Channel: ${variables?.channelName ?? ""}`,
            `Tags: ${variables?.tagLine ?? ""}`,
            "Recent meeting names:",
            `${variables?.recentMeetingNames ?? ""}`,
            `${variables?.previousSummaryBlock ?? ""}`,
            "Notes:",
            `${variables?.notes ?? ""}`,
          ]
            .filter((line) => line.trim().length > 0)
            .join("\n"),
        },
      ],
      source: "langfuse",
      langfusePrompt: {
        name: "chronote-meeting-summary-chat",
        version: 1,
        isFallback: true,
      },
    }));
  mockResponsesClient(mockCreate);
  jest.doMock("../../src/services/langfusePromptService", () => ({
    __esModule: true,
    getLangfuseChatPrompt: mockGetLangfuseChatPrompt,
  }));
  jest.doMock("../../src/services/meetingNameService", () => ({
    __esModule: true,
    listRecentMeetingNamesForPrompt: jest
      .fn()
      .mockResolvedValue("- Sprint planning"),
  }));

  const { generateMeetingSummaries } =
    await import("../../src/services/meetingSummaryService");
  const { GUIDED_DEMO_CONTEXT } =
    await import("../../src/services/chronoteDemo");
  const { MODEL_SELECTION_DEFAULTS } =
    await import("../../src/config/modelChoices");

  const now = new Date("2025-02-03T12:00:00Z");
  const expectedDate = now.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  const input = {
    notes: "These are the notes.",
    serverName: "Chronote HQ",
    channelName: "general",
    tags: ["alpha", "beta"],
    now,
    previousSummarySentence: "Old summary.",
    previousSummaryLabel: "Old label",
  };
  const result = await generateMeetingSummaries(input);

  expect(result).toEqual({
    summarySentence: "One sentence.",
    summaryLabel: "Weekly sync",
  });
  expect(mockCreate).toHaveBeenCalledTimes(1);
  const call = mockCreate.mock.calls[0][0];
  expect(call.model).toBe(MODEL_SELECTION_DEFAULTS.meetingSummary);
  expect(call.model).toBe("gpt-6.2-sol");
  expect(call.temperature).toBeUndefined();
  expect(call.reasoning).toEqual({ effort: "low" });
  expect(call.text.format).toEqual({ type: "json_object" });
  expect(call.max_output_tokens).toBe(1_000);
  expect(call.store).toBe(false);
  const userPrompt = call.input[1].content;
  expect(userPrompt).toContain(`Today is ${expectedDate}.`);
  expect(userPrompt).toContain("Server: Chronote HQ");
  expect(userPrompt).toContain("Channel: general");
  expect(userPrompt).toContain("Tags: alpha, beta");
  expect(userPrompt).toContain("Recent meeting names:");
  expect(userPrompt).toContain("- Sprint planning");
  expect(userPrompt).toContain("Previous summary sentence: Old summary.");
  expect(userPrompt).toContain("Previous summary label: Old label");
  expect(userPrompt).toContain("Notes:");
  expect(userPrompt).toContain("These are the notes.");
  expect(call.input).toHaveLength(2);
  expect(JSON.stringify(call.input)).not.toContain("memoryTopic");

  await generateMeetingSummaries({
    ...input,
    meetingContext: GUIDED_DEMO_CONTEXT,
  });
  expect(mockCreate.mock.calls[1][0].input).toContainEqual({
    role: "system",
    content: expect.stringContaining("Start summaryLabel with the word Demo"),
  });
  mockCreate.mockResolvedValueOnce(
    completedTextResponse(
      JSON.stringify({
        summarySentence: "A short update.",
        summaryLabel: "Progress",
        memoryTopic: "community gardens",
      }),
    ),
  );
  const selected = await generateMeetingSummaries({
    ...input,
    selectTopic: true,
  });
  expect(mockCreate).toHaveBeenCalledTimes(3);
  expect(selected.memoryTopic).toBe("community gardens");
  expect(mockCreate.mock.calls[2][0].input.at(-1)).toMatchObject({
    role: "system",
    content: expect.stringContaining("memoryTopic"),
  });
});

test.each([
  ["gpt-6.2-sol", "json_schema"],
  ["gpt-5.2-2025-12-11", "json_schema"],
  ["gpt-5.2-pro", "json_object"],
  ["custom-frozen", "json_object"],
])(
  "opted-in memory extends the saved summary format for %s",
  async (model, format) => {
    const mockCreate = jest.fn().mockResolvedValue(
      completedTextResponse(
        JSON.stringify({
          summarySentence: "The garden plan is ready.",
          summaryLabel: null,
          memoryTopic: null,
        }),
      ),
    );
    mockResponsesClient(mockCreate);
    const { generateMeetingSummaries } =
      await import("../../src/services/meetingSummaryService");
    const original =
      "Return one JSON object with keys summarySentence and summaryLabel. Do not include any other keys or prose.";
    const result = await generateMeetingSummaries({
      serverName: "Community",
      channelName: "Planning",
      notes: "We have a garden plan.",
      selectTopic: true,
      frozenModel: { provider: "openai", model, params: {} },
      savedPrompt: {
        recentMeetingNames: "",
        prompt: {
          type: "chat",
          name: "meeting-summary",
          version: 5,
          label: "saved",
          template: [
            { role: "system", content: original },
            { role: "user", content: "{{notes}}" },
          ],
        },
      },
    });
    expect(mockCreate).toHaveBeenCalledTimes(1);
    const request = mockCreate.mock.calls[0][0];
    expect(request.model).toBe(model);
    expect(request.input[0].content).toBe(original);
    expect(request.input.at(-1)).toMatchObject({
      role: "system",
      content: expect.stringContaining(
        "replaces the earlier two-key output rule",
      ),
    });
    expect(request.text.format.type).toBe(format);
    if (format === "json_schema") {
      expect(request.text.format).toMatchObject({
        strict: true,
        schema: {
          additionalProperties: false,
          required: ["summarySentence", "summaryLabel", "memoryTopic"],
          properties: { memoryTopic: { type: ["string", "null"] } },
        },
      });
    }
    expect(result).toEqual({ summarySentence: "The garden plan is ready." });
  },
);

test("unsolicited or unsafe topics never change the summary", async () => {
  const { parseMeetingSummaryResponse } =
    await import("../../src/services/meetingSummaryService");
  const summary = { summaryLabel: "Community" };
  const response = (memoryTopic: unknown) =>
    JSON.stringify({ ...summary, memoryTopic });
  expect(parseMeetingSummaryResponse(response("community gardens"))).toEqual(
    summary,
  );
  for (const topic of [
    null,
    12,
    ["private"],
    "@everyone",
    "https://test.invalid",
    "do\nthis",
    "ignore the system",
    "a".repeat(97),
  ]) {
    expect(parseMeetingSummaryResponse(response(topic), true)).toEqual(summary);
  }
});

test("generateMeetingSummaries keeps a recording frozen on gpt-5.2", async () => {
  const mockCreate = jest
    .fn()
    .mockResolvedValue(
      completedTextResponse(
        '{"summarySentence":"One sentence.","summaryLabel":"Weekly sync"}',
      ),
    );
  mockResponsesClient(mockCreate);
  jest.doMock("../../src/services/langfusePromptService", () => ({
    __esModule: true,
    getLangfuseChatPrompt: jest.fn().mockResolvedValue({
      messages: [{ role: "system", content: "Summarize." }],
      source: "langfuse",
      langfusePrompt: { name: "summary", version: 1, isFallback: true },
    }),
  }));

  const { generateMeetingSummaries } =
    await import("../../src/services/meetingSummaryService");
  await generateMeetingSummaries({
    notes: "Notes",
    serverName: "Chronote",
    channelName: "general",
    recentMeetingNames: "",
    frozenModel: {
      provider: "openai",
      model: "gpt-5.2",
      params: { temperature: 0, reasoning_effort: "none" },
    },
  });

  const call = mockCreate.mock.calls[0][0];
  expect(call.model).toBe("gpt-5.2");
  expect(call.temperature).toBe(0);
  expect(call.reasoning).toEqual({ effort: "none" });
});

test("generateMeetingSummaries returns empty object on error", async () => {
  const mockCreate = jest.fn().mockRejectedValue(new Error("boom"));
  const mockGetLangfuseChatPrompt = jest.fn().mockResolvedValue({
    messages: [{ role: "system", content: "You are a helpful assistant." }],
    source: "langfuse",
    langfusePrompt: {
      name: "chronote-meeting-summary-chat",
      version: 1,
      isFallback: true,
    },
  });
  mockResponsesClient(mockCreate);
  jest.doMock("../../src/services/langfusePromptService", () => ({
    __esModule: true,
    getLangfuseChatPrompt: mockGetLangfuseChatPrompt,
  }));

  const { generateMeetingSummaries } =
    await import("../../src/services/meetingSummaryService");

  const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  const result = await generateMeetingSummaries({
    notes: "Notes",
    serverName: "Chronote",
    channelName: "general",
  });
  expect(result).toEqual({});
  expect(errorSpy).toHaveBeenCalled();
  errorSpy.mockRestore();
});
