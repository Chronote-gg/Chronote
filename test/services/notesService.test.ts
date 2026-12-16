import { completedTextResponse } from "../../src/testSupport/openaiResponse";
import { describe, expect, test, jest } from "@jest/globals";
import type {
  MeetingData,
  MeetingNotesInput,
} from "../../src/types/meeting-data";

const USER_ID = "200000000000000001";
const ROLE_ID = "300000000000000001";

const buildMeeting = (): MeetingData =>
  ({
    meetingId: "meeting-1",
    creator: { id: "user-1" },
    guild: { id: "guild-1" },
    voiceChannel: { id: "voice-1" },
    participants: new Map([[USER_ID, { id: USER_ID, username: "user-a" }]]),
  }) as MeetingData;

const loadModule = async (notesOutput = "notes output", realChat = false) => {
  jest.resetModules();
  const getNotesPrompt = jest.fn().mockResolvedValue({
    messages: [{ role: "system", content: "prompt" }],
    langfusePrompt: { name: "notes", version: 1, isFallback: false },
    promptVisibleRoleIds: [ROLE_ID],
  });
  const chat = jest.fn().mockResolvedValue(notesOutput);

  jest.doMock("../../src/services/notesPromptService", () => ({
    getNotesPrompt,
  }));
  jest.doMock("../../src/services/openaiChatService", () =>
    realChat
      ? jest.requireActual("../../src/services/openaiChatService")
      : {
          ...jest.requireActual<object>("../../src/services/openaiChatService"),
          chat,
        },
  );
  const end = jest.fn();
  const startObservation = jest.fn(() => ({ end }));
  jest.doMock("@langfuse/tracing", () => ({ startObservation }));
  jest.doMock("../../src/services/langfuseClient", () => ({
    isLangfuseTracingEnabled: () => true,
  }));

  const module = await import("../../src/services/notesService");
  return { module, chat, getNotesPrompt, startObservation, end };
};

describe("notesService", () => {
  test("adds untrusted past topics separately without mutating a frozen prompt", async () => {
    const { module, chat, getNotesPrompt } = await loadModule();
    const meeting: MeetingNotesInput = {
      ...buildMeeting(),
      meetingMemory: { epoch: "internal", topics: ["community gardens"] },
    };
    await module.getNotes(meeting);
    const sent = chat.mock.calls[0][1].messages;
    expect(sent[0]).toEqual({ role: "system", content: "prompt" });
    expect(sent[1]).toMatchObject({
      role: "system",
      content: expect.stringContaining("may not reflect"),
    });
    expect(sent[2]).toEqual({
      role: "user",
      content: JSON.stringify({ pastTopics: ["community gardens"] }),
    });
    expect((await getNotesPrompt.mock.results[0].value).messages).toHaveLength(
      1,
    );
  });
  test("getNotes uses the notes prompt and chat helper", async () => {
    const { module, chat, getNotesPrompt } = await loadModule();
    const meeting = buildMeeting();

    const output = await module.getNotes(meeting);

    expect(output).toBe("notes output");
    expect(getNotesPrompt).toHaveBeenCalledWith(meeting);
    expect(chat).toHaveBeenCalledWith(
      meeting,
      { messages: [{ role: "system", content: "prompt" }] },
      expect.objectContaining({
        traceName: "notes",
        generationName: "notes",
      }),
    );
  });

  test("getNotes keeps mentions the model was actually given", async () => {
    const notes = `- <@${USER_ID}> drafts it, <@&${ROLE_ID}> reviews.`;
    const { module } = await loadModule(notes);

    expect(await module.getNotes(buildMeeting())).toBe(notes);
  });

  test("getNotes strips mention ids the model invented", async () => {
    const { module } = await loadModule(
      "- <@&399999999999999999> and <@299999999999999999> follow up.",
    );

    expect(await module.getNotes(buildMeeting())).toBe("- and follow up.");
  });
});

test("final notes telemetry emits one sanitized artifact after continuation", async () => {
  const create = jest
    .fn()
    .mockResolvedValueOnce({
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output_text: "First part. ",
      output: [],
    })
    .mockResolvedValueOnce(
      completedTextResponse("Last part. <@299999999999999999>"),
    );
  jest.doMock("../../src/services/openaiClient", () => ({
    createOpenAIClient: () => ({ responses: { create } }),
    buildOpenAISafetyIdentifier: () => "synthetic",
  }));
  const fixture = await loadModule("", true);
  const { module, startObservation, end } = fixture;
  expect(await module.getNotes(buildMeeting())).toBe("First part. Last part. ");
  expect(startObservation).toHaveBeenCalledWith(
    "notes-final-artifact",
    {
      input: [{ role: "system", content: "prompt" }],
      output: "First part. Last part. ",
    },
    { parentSpanContext: undefined },
  );
  jest.doMock("../../src/services/langfusePromptService", () => ({
    getLangfuseChatPrompt: fixture.getNotesPrompt,
  }));
  const { generateMeetingSummaries } =
    await import("../../src/services/meetingSummaryService");
  const parent = {
    traceId: "1".repeat(32),
    spanId: "2".repeat(16),
    traceFlags: 1,
  };
  create.mockResolvedValueOnce(
    completedTextResponse('{"summarySentence":" S ","summaryLabel":" L "}'),
  );
  await generateMeetingSummaries({
    notes: "notes",
    serverName: "server",
    channelName: "channel",
    recentMeetingNames: "",
    parentSpanContext: parent,
  });
  expect(startObservation).toHaveBeenCalledTimes(2);
  expect(startObservation).toHaveBeenLastCalledWith(
    "meeting-summary-final-artifact",
    {
      input: [{ role: "system", content: "prompt" }],
      output: { summarySentence: "S", summaryLabel: "L" },
    },
    { asType: "span", parentSpanContext: parent },
  );
  expect(end).toHaveBeenCalledTimes(2);
});

test("notes and verified chapter offsets come back from one structured notes call", async () => {
  const { module, chat } = await loadModule(
    JSON.stringify({
      notes: "Complete notes.",
      chapters: [
        { title: "New topic <@299999999999999999>", anchorId: "s2" },
        { title: "Invented", anchorId: "s9" },
      ],
    }),
  );
  const meeting: MeetingNotesInput = {
    ...buildMeeting(),
    chapterCandidates: [
      { id: "s2", text: "A different topic begins", seconds: 36.125 },
    ],
  };

  expect(await module.getNotes(meeting)).toBe("Complete notes.");
  expect(meeting.generatedChapters).toEqual([
    { title: "New topic", seconds: 36.125 },
  ]);
  expect(chat).toHaveBeenCalledTimes(1);
  expect(chat).toHaveBeenCalledWith(
    meeting,
    {
      messages: expect.arrayContaining([
        expect.objectContaining({
          role: "system",
          content: expect.stringContaining(
            "Finalize the notes field. Then select optional chapters.",
          ),
        }),
      ]),
    },
    expect.objectContaining({
      format: expect.objectContaining({ kind: "json_schema" }),
    }),
  );
});

test("notes still complete when the structured response cannot be used", async () => {
  const { module, chat } = await loadModule("fallback notes");
  chat.mockResolvedValueOnce("bad JSON");
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const meeting: MeetingNotesInput = {
      ...buildMeeting(),
      chapterCandidates: [{ id: "s1", text: "Opening", seconds: 0 }],
    };
    expect(await module.getNotes(meeting)).toBe("fallback notes");
    expect(meeting.generatedChapters).toBeUndefined();
    expect(chat).toHaveBeenCalledTimes(2);
  } finally {
    warn.mockRestore();
  }
});

test.each([
  [
    '{"notes":"Complete \\"quoted\\" notes.","chapters":[{"title":"',
    "max_output_tokens",
    'Complete "quoted" notes.',
    1,
  ],
  ['{"notes":"An unfinished note', "max_output_tokens", "fallback notes", 2],
  ['{"notes":"Filtered","chapters":[', "content_filter", "fallback notes", 2],
] as const)(
  "handles incomplete structured output %s (%s)",
  async (partialOutput, reason, expectedNotes, calls) => {
    const create = jest
      .fn()
      .mockResolvedValueOnce({
        status: "incomplete",
        incomplete_details: { reason },
        output_text: partialOutput,
        output: [],
      })
      .mockResolvedValueOnce(completedTextResponse("fallback notes"));
    jest.doMock("../../src/services/openaiClient", () => ({
      createOpenAIClient: () => ({ responses: { create } }),
      buildOpenAISafetyIdentifier: () => "synthetic",
    }));
    const { module } = await loadModule("", true);
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const meeting: MeetingNotesInput = {
        ...buildMeeting(),
        chapterCandidates: [{ id: "s1", text: "Opening", seconds: 0 }],
      };
      expect(await module.getNotes(meeting)).toBe(expectedNotes);
      expect(meeting.generatedChapters).toBeUndefined();
      expect(create).toHaveBeenCalledTimes(calls);
    } finally {
      warn.mockRestore();
    }
  },
);

test.each(["gpt-5.2-pro-2025-12-11", "gpt-4-turbo-2024-04-09"])(
  "uses one plain notes request for a frozen model outside the chapter model list (%s)",
  async (model) => {
    const { module, chat } = await loadModule();
    const selectedModel = { model, params: {} };
    await expect(
      module.getNotes({
        ...buildMeeting(),
        frozenModels: { notes: selectedModel, meetingSummary: selectedModel },
        chapterCandidates: [{ id: "s1", text: "Opening", seconds: 0 }],
      }),
    ).resolves.toBe("notes output");
    expect(chat).toHaveBeenCalledTimes(1);
    expect(chat.mock.calls[0]?.[2]).not.toHaveProperty("format");
  },
);

test("bounds duplicate anchor input while sampling across the whole meeting", async () => {
  const { module, chat } = await loadModule(
    '{"notes":"Complete","chapters":[]}',
  );
  const chapterCandidates = Array.from({ length: 500 }, (_, index) => ({
    id: `s${index + 1}`,
    text: "a".repeat(160),
    seconds: index,
  }));
  await module.getNotes({ ...buildMeeting(), chapterCandidates });
  const request = chat.mock.calls[0]?.[1] as {
    messages: { content: string }[];
  };
  const anchorPayload = request.messages.at(-1)!.content;
  const anchors = JSON.parse(anchorPayload.split("\n")[1]) as [
    string,
    string,
  ][];
  expect(anchors).toHaveLength(120);
  expect(anchors[0]).toEqual(["s1", "a".repeat(96)]);
  expect(anchors.at(-1)).toEqual(["s500", "a".repeat(96)]);
});

test("uses plain notes for the explicit long-story prompt", async () => {
  const { module, chat, getNotesPrompt } = await loadModule();
  const { config } = await import("../../src/services/configService");
  getNotesPrompt.mockResolvedValue({
    messages: [{ role: "system", content: "long-story prompt" }],
    langfusePrompt: {
      name: config.langfuse.notesLongStoryPromptName,
      version: 1,
      isFallback: true,
    },
    promptVisibleRoleIds: [],
  });
  await expect(
    module.getNotes({
      ...buildMeeting(),
      chapterCandidates: [{ id: "s1", text: "Opening", seconds: 0 }],
    }),
  ).resolves.toBe("notes output");
  expect(chat).toHaveBeenCalledTimes(1);
  expect(chat.mock.calls[0]?.[2]).not.toHaveProperty("format");
});

test("telemetry failure preserves finalized notes", async () => {
  const { module, startObservation } = await loadModule();
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  startObservation.mockImplementation(() => {
    throw new Error("synthetic telemetry failure");
  });
  await expect(module.getNotes(buildMeeting())).resolves.toBe("notes output");
  expect(warn).toHaveBeenCalledWith("Final notes telemetry unavailable");
  warn.mockRestore();
});
