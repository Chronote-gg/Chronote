/** @jest-environment node */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startObservation } from "@langfuse/tracing";
import {
  buildSpeakerTurns,
  DeepgramRequestError,
  mapOffsetToWallClock,
  requestDiarization,
  type DiarizedWord,
} from "../deepgramDiarizationService";
import {
  mockObservationEnd as mockEnd,
  mockObservationUpdate as mockUpdate,
} from "../../testSupport/langfuseTracingMock";

jest.mock("../configService", () => ({
  config: { deepgram: { apiKey: "test-key" } },
}));
jest.mock("../unifiedConfigService", () => ({
  resolveConfigValue: jest.fn(),
  resolveBooleanValue: jest.fn(),
}));
jest.mock(
  "../langfuseClient",
  () =>
    jest.requireActual<typeof import("../../testSupport/langfuseTracingMock")>(
      "../../testSupport/langfuseTracingMock",
    ).langfuseClientModuleMock,
);
jest.mock(
  "@langfuse/tracing",
  () =>
    jest.requireActual<typeof import("../../testSupport/langfuseTracingMock")>(
      "../../testSupport/langfuseTracingMock",
    ).langfuseTracingModuleMock,
);
const mockStartObservation = jest.mocked(startObservation);

const audioPath = join(
  mkdtempSync(join(tmpdir(), "deepgram-diarization-")),
  "audio.mp3",
);
writeFileSync(audioPath, Buffer.from([0xff, 0xfb, 0x90, 0x00]));

const fixtureWord = (
  word: string,
  start: number,
  end: number,
  speaker?: number,
) => ({
  word: word.toLowerCase().replace(/[^a-z]/g, ""),
  punctuated_word: word,
  start,
  end,
  speaker,
});

const DEEPGRAM_OK = {
  metadata: {
    request_id: "req-1",
    duration: 12.5,
    diarize_info: { arch: "v2" },
  },
  results: {
    channels: [
      {
        alternatives: [
          {
            words: [
              fixtureWord("Hello,", 0.08, 0.32, 0),
              fixtureWord("everyone.", 0.4, 0.9, 0),
              fixtureWord("Shall", 1.2, 1.5, 0),
              fixtureWord("we", 1.5, 1.6, 0),
              fixtureWord("Yes,", 2.1, 2.4, 1),
              fixtureWord("please.", 2.5, 2.9, 1),
            ],
          },
        ],
      },
    ],
  },
};

const withWords = (words: ReturnType<typeof fixtureWord>[]) => ({
  ...DEEPGRAM_OK,
  results: { channels: [{ alternatives: [{ words }] }] },
});

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

const realFetchThatHonoursSignal = async (
  _input: string | URL | Request,
  init?: RequestInit,
) => {
  init?.signal?.throwIfAborted();
  return jsonResponse(DEEPGRAM_OK);
};

beforeEach(() => jest.clearAllMocks());

const word = (
  text: string,
  start: number,
  end: number,
  speaker?: number,
): DiarizedWord => ({ text, startSeconds: start, endSeconds: end, speaker });

test("a speaker change starts a turn, numbered by first appearance", () => {
  const turns = buildSpeakerTurns([
    word("hi", 0, 0.2, 7),
    word("all", 0.3, 0.5, 7),
    word("hey", 0.6, 0.8, 2),
    word("ok", 0.9, 1, 7),
  ]);
  expect(turns).toEqual([
    { speakerIndex: 1, startSeconds: 0, text: "hi all" },
    { speakerIndex: 2, startSeconds: 0.6, text: "hey" },
    { speakerIndex: 1, startSeconds: 0.9, text: "ok" },
  ]);
});

test("a two second pause splits a turn by the same speaker", () => {
  const turns = buildSpeakerTurns([
    word("one", 0, 0.5, 0),
    word("two", 2.5, 3, 0),
  ]);
  expect(turns.map((t) => t.text)).toEqual(["one", "two"]);
  expect(turns.every((t) => t.speakerIndex === 1)).toBe(true);
});

test("a turn longer than sixty seconds is split", () => {
  const words = Array.from({ length: 80 }, (_, i) =>
    word(`w${i}`, i, i + 0.9, 0),
  );
  const turns = buildSpeakerTurns(words);
  expect(turns).toHaveLength(2);
  expect(turns[1].startSeconds).toBe(60);
});

test("a word with no speaker joins the current turn", () => {
  const turns = buildSpeakerTurns([
    word("uh", 0, 0.2),
    word("hello", 0.3, 0.6, 4),
    word("there", 0.7, 1),
  ]);
  expect(turns).toEqual([
    { speakerIndex: 1, startSeconds: 0, text: "uh hello there" },
  ]);
});

test("no words gives no turns", () =>
  expect(buildSpeakerTurns([])).toEqual([]));

const JOB_CREATED_AT = "2026-01-06T17:00:00.000Z";

test.each([
  [
    "an offset maps to its segment's wall-clock start",
    ["2026-01-06T18:00:00.000Z", "2026-01-06T18:01:03.000Z"],
    "2026-01-06T18:01:04.500Z",
  ],
  [
    "identical segment start times fall back to the offset from the first",
    ["2026-01-06T18:00:00.000Z", "2026-01-06T18:00:00.000Z"],
    "2026-01-06T18:01:01.500Z",
  ],
  [
    "an unparseable start time falls back to the offset from the first valid one",
    ["not-a-time", "2026-01-06T18:01:03.000Z"],
    "2026-01-06T18:02:04.500Z",
  ],
  [
    "no parseable start time falls back to the offset from the job creation",
    ["not-a-time", ""],
    "2026-01-06T17:01:01.500Z",
  ],
])("%s", (_name, segmentStartedAt, expected) => {
  expect(
    mapOffsetToWallClock({
      offsetSeconds: 61.5,
      boundaries: [0, 60],
      segmentStartedAt,
      fallbackStartedAt: JOB_CREATED_AT,
    }),
  ).toBe(expected);
});

test("the request is private, diarized and never uses the deprecated flag", async () => {
  const fetchImpl = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>(
    async () => jsonResponse(DEEPGRAM_OK),
  );
  await requestDiarization({ audioPath, fetchImpl });
  const url = new URL(String(fetchImpl.mock.calls[0][0]));
  expect(url.origin + url.pathname).toBe("https://api.deepgram.com/v1/listen");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    model: "nova-3",
    diarize_model: "latest",
    language: "multi",
    smart_format: "true",
    mip_opt_out: "true",
  });
  expect(fetchImpl.mock.calls[0][1]?.headers).toMatchObject({
    Authorization: "Token test-key",
    "Content-Type": "audio/mpeg",
  });
});

test("a response parses to words, request id and duration", async () => {
  const result = await requestDiarization({
    audioPath,
    fetchImpl: async () => jsonResponse(DEEPGRAM_OK),
  });
  expect(result.words[0]).toEqual({
    text: "Hello,",
    startSeconds: 0.08,
    endSeconds: 0.32,
    speaker: 0,
  });
  expect(result).toMatchObject({
    requestId: "req-1",
    audioSeconds: 12.5,
    diarizerArch: "v2",
  });
});

test.each([
  [400, true],
  [401, true],
  [402, true],
  [403, true],
  [429, false],
  [500, false],
  [504, false],
])("status %i is terminal=%s", async (status, terminal) => {
  await expect(
    requestDiarization({
      audioPath,
      fetchImpl: async () => new Response("no", { status }),
    }),
  ).rejects.toMatchObject({
    name: "DeepgramRequestError",
    providerStatus: status,
    terminal,
  });
});

test("a malformed body is a transient error", async () => {
  await expect(
    requestDiarization({
      audioPath,
      fetchImpl: async () => jsonResponse({ results: {} }),
    }),
  ).rejects.toMatchObject({ name: "DeepgramRequestError", terminal: false });
});

test("a caller abort is rethrown as an abort, not a provider error", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    requestDiarization({
      audioPath,
      signal: controller.signal,
      fetchImpl: realFetchThatHonoursSignal,
    }),
  ).rejects.toBe(controller.signal.reason);
});

test("a network error is a transient provider error with no status", async () => {
  await expect(
    requestDiarization({
      audioPath,
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    }),
  ).rejects.toMatchObject({
    name: "DeepgramRequestError",
    terminal: false,
    providerStatus: undefined,
  });
});

test.each([
  [
    "a network error",
    async () => {
      throw new TypeError("fetch failed");
    },
    "TypeError",
  ],
  [
    "the request timeout",
    async () => {
      throw new DOMException("timed out", "TimeoutError");
    },
    "TimeoutError",
  ],
  ["a malformed body", async () => jsonResponse({ results: {} }), "ZodError"],
  [
    "a result with no speaker labels",
    async () =>
      jsonResponse(
        withWords([fixtureWord("Hello", 0, 0.3), fixtureWord("there", 0.4, 1)]),
      ),
    "MissingSpeakerLabelsError",
  ],
])(
  "%s keeps its cause so the failure log can tell it apart",
  async (_name, fetchImpl, causeName) => {
    const outcome = await requestDiarization({ audioPath, fetchImpl }).catch(
      (error: unknown) => error,
    );
    expect(outcome).toBeInstanceOf(DeepgramRequestError);
    expect(outcome).toMatchObject({
      terminal: false,
      providerStatus: undefined,
      cause: { name: causeName },
    });
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ level: "ERROR" }),
    );
  },
);

test.each([
  ["no words", []],
  [
    "only some speaker labels",
    [fixtureWord("Hello", 0, 0.3, 0), fixtureWord("there", 0.4, 1)],
  ],
])("a result with %s resolves", async (_name, words) => {
  const result = await requestDiarization({
    audioPath,
    fetchImpl: async () => jsonResponse(withWords(words)),
  });
  expect(result.words).toHaveLength(words.length);
});

test("a missing audio file is a local error, not a provider error", async () => {
  const outcome = await requestDiarization({
    audioPath: join(tmpdir(), "deepgram-diarization-missing", "audio.mp3"),
    fetchImpl: async () => jsonResponse(DEEPGRAM_OK),
  }).catch((error: unknown) => error);
  expect(outcome).not.toBeInstanceOf(DeepgramRequestError);
  expect(outcome).toMatchObject({ code: "ENOENT" });
});

test("a failed response's body is cancelled, not read", async () => {
  const response = new Response("provider detail", { status: 500 });
  const cancel = jest.spyOn(response.body!, "cancel");
  const text = jest.spyOn(response, "text");
  await expect(
    requestDiarization({ audioPath, fetchImpl: async () => response }),
  ).rejects.toMatchObject({ providerStatus: 500 });
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(text).not.toHaveBeenCalled();
});

test("the trace carries audio seconds and no words", async () => {
  await requestDiarization({
    audioPath,
    fetchImpl: async () => jsonResponse(DEEPGRAM_OK),
  });
  expect(mockUpdate).toHaveBeenCalledWith(
    expect.objectContaining({ usageDetails: { input_audio_seconds: 12.5 } }),
  );
  expect(mockEnd).toHaveBeenCalledTimes(1);
  expect(
    JSON.stringify([mockStartObservation.mock.calls, mockUpdate.mock.calls]),
  ).not.toContain("Hello");
});
