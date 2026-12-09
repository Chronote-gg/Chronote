/** @jest-environment node */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { jest } from "@jest/globals";
import { z } from "zod";
import {
  buildDesktopJob,
  buildSegment,
  twoSpeakerDiarizationResult,
} from "../../testSupport/personalMediaUploadFixtures";
import type {
  PersonalRecordingSegmentRecord,
  PersonalRecordingSourceRecord,
} from "../../types/db";
import {
  DeepgramRequestError,
  type DiarizationResult,
  MissingSpeakerLabelsError,
} from "../deepgramDiarizationService";
import { quoteFfmpegConcatPath } from "../../audio/ffmpegLifecycle";
import { markPersonalRecordingUploadSegmentProcessed } from "../personalMediaUploadService";
import {
  diarizeRecordingSourceIfEnabled,
  type DiarizationCheckpoint,
  type DiarizedSourceDeps,
} from "../personalRecordingDiarizedSource";
import type { FfmpegFakeRun } from "../testFixtures/personalMediaUploadFfmpeg.fixture";
import {
  mockIsDesktopDiarizationEnabled,
  mockRequestDiarization,
} from "../../testSupport/deepgramDiarizationMock";

const mockStoredObjects = new Map<string, string>();
let mockCheckpointWriteFails = false;
const mockFfmpegRuns: FfmpegFakeRun[] = [];
let mockFailingOutputSuffix: string | undefined;

jest.mock("../deepgramDiarizationService", () =>
  jest
    .requireActual<typeof import("../../testSupport/deepgramDiarizationMock")>(
      "../../testSupport/deepgramDiarizationMock",
    )
    .deepgramDiarizationModuleMock(),
);
jest.mock("../storageService", () => ({
  fetchJsonFromS3: async (key: string) => {
    const raw = mockStoredObjects.get(key);
    return raw === undefined ? undefined : JSON.parse(raw);
  },
  uploadObjectToS3: async (key: string, body: string) => {
    if (mockCheckpointWriteFails) return undefined;
    mockStoredObjects.set(key, body);
    return key;
  },
}));
jest.mock("../personalMediaUploadService", () => ({
  markPersonalRecordingUploadSegmentProcessed: jest.fn(
    async (segment: unknown) => segment,
  ),
}));
jest.mock("fluent-ffmpeg", () =>
  jest
    .requireActual<
      typeof import("../testFixtures/personalMediaUploadFfmpeg.fixture")
    >("../testFixtures/personalMediaUploadFfmpeg.fixture")
    .createPersonalUploadFfmpegFake({
      getConcatLists: () => [],
      isHeld: () => false,
      captureEnd: () => undefined,
      getKill: () => jest.fn(),
      getRuns: () => mockFfmpegRuns,
      failureFor: (outputPath: string) =>
        mockFailingOutputSuffix && outputPath.endsWith(mockFailingOutputSuffix)
          ? new Error("synthetic ffmpeg detail")
          : undefined,
    }),
);

const CHECKPOINT_KEY =
  "personal/user-1/upload-1/diarization/system_output.json";
const SYSTEM_SOURCE: PersonalRecordingSourceRecord = {
  sourceId: "system_output",
  kind: "system_output",
  label: "System/Other",
};
const CLAIM = {
  uploadId: "upload-1",
  instanceId: "instance-1",
  attempt: 1,
  claimId: "synthetic-claim",
  nowEpochSeconds: 1,
};

let sourceDir: string;
let probedSeconds: number;
let errorSpy: jest.SpiedFunction<typeof console.error>;

const segmentDir = (segment: PersonalRecordingSegmentRecord) =>
  path.join(sourceDir, `segment-${segment.sequence}`);
// Deliberately not `<segmentDir>/source`, so the provider input must use the
// path the normalizer returns rather than rebuild it.
const originalPath = (segment: PersonalRecordingSegmentRecord) =>
  path.join(sourceDir, `original-${segment.sequence}.upload`);

const buildDeps = () =>
  ({
    downloadAndNormalize: jest.fn(
      async (segment: PersonalRecordingSegmentRecord) => ({
        audioPath: path.join(segmentDir(segment), "audio.mp3"),
        sourcePath: originalPath(segment),
        durationSeconds: segment.durationMillis / 1000,
      }),
    ),
    concatForPlayback: jest.fn(async () => undefined),
    probeDurationSeconds: jest.fn<DiarizedSourceDeps["probeDurationSeconds"]>(
      async () => probedSeconds,
    ),
    updateProgress: jest.fn(async () => undefined),
    claim: CLAIM,
  }) satisfies DiarizedSourceDeps;

const runSource = (
  overrides: {
    source?: PersonalRecordingSourceRecord;
    allowProviderCall?: boolean;
    signal?: AbortSignal;
    deps?: DiarizedSourceDeps;
  } = {},
) =>
  diarizeRecordingSourceIfEnabled(
    {
      job: buildDesktopJob(),
      source: overrides.source ?? SYSTEM_SOURCE,
      segments: [
        buildSegment(0, "submitted", "system_output"),
        buildSegment(1, "submitted", "system_output"),
      ],
      sourceDir,
      signal: overrides.signal,
      allowProviderCall: overrides.allowProviderCall ?? true,
    },
    overrides.deps ?? buildDeps(),
  );

const linesFor = (token: string) =>
  errorSpy.mock.calls.filter(([logged]) => logged === token);
const failureLines = () => linesFor("DeepgramDiarizationFailed");
const inputFailureLines = () => linesFor("DiarizationInputFailed");

const wordAt = (startSeconds: number): DiarizationResult => ({
  words: [
    { text: "Hello", startSeconds, endSeconds: startSeconds + 0.3, speaker: 0 },
  ],
  requestId: "request-1",
  audioSeconds: 2,
});

const savedCheckpoint = (): DiarizationCheckpoint => ({
  version: 1,
  provider: "deepgram",
  model: "nova-3",
  requestId: "request-1",
  audioSeconds: 2,
  turns: [
    { speakerIndex: 1, startedAt: "2026-01-06T18:00:00.100Z", text: "Hello" },
  ],
});

beforeEach(() => {
  jest.clearAllMocks();
  sourceDir = mkdtempSync(path.join(tmpdir(), "diarized-source-"));
  probedSeconds = 1;
  mockStoredObjects.clear();
  mockCheckpointWriteFails = false;
  mockFfmpegRuns.length = 0;
  mockFailingOutputSuffix = undefined;
  mockRequestDiarization.mockReset();
  mockIsDesktopDiarizationEnabled.mockResolvedValue(true);
  errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

test("the system source becomes speaker turns and its segments are marked processed", async () => {
  mockRequestDiarization.mockResolvedValue(twoSpeakerDiarizationResult());
  const deps = buildDeps();
  const result = await runSource({ deps });
  expect(result?.segments.map((s) => [s.userId, s.displayName])).toEqual([
    ["system:upload-1:speaker-1", "Speaker 1"],
    ["system:upload-1:speaker-2", "Speaker 2"],
  ]);
  expect(result).toMatchObject({
    audioPath: path.join(sourceDir, "audio.mp3"),
    durationSeconds: 2,
    failedChunks: 0,
  });
  expect(markPersonalRecordingUploadSegmentProcessed).toHaveBeenCalledTimes(2);
  expect(markPersonalRecordingUploadSegmentProcessed).toHaveBeenCalledWith(
    expect.objectContaining({ sequence: 1 }),
    {},
    CLAIM,
  );
  expect(deps.updateProgress).toHaveBeenCalledTimes(1);
  const saved: DiarizationCheckpoint = JSON.parse(
    mockStoredObjects.get(CHECKPOINT_KEY) ?? "{}",
  );
  expect(saved).toMatchObject({ version: 1, requestId: "request-1" });
});

test("a saved checkpoint is reused without calling the provider", async () => {
  mockStoredObjects.set(CHECKPOINT_KEY, JSON.stringify(savedCheckpoint()));
  const result = await runSource();
  expect(mockRequestDiarization).not.toHaveBeenCalled();
  expect(result?.segments.map((s) => s.displayName)).toEqual(["Speaker 1"]);
});

test.each([
  [401, true],
  [503, false],
])(
  "provider status %i (terminal %s) falls back and logs exactly once",
  async (providerStatus, terminal) => {
    const error = new DeepgramRequestError({ providerStatus });
    expect(error.terminal).toBe(terminal);
    mockRequestDiarization.mockRejectedValue(error);
    await expect(runSource()).resolves.toBeUndefined();
    const lines = failureLines();
    expect(lines).toHaveLength(1);
    expect(lines[0][1]).toMatchObject({
      providerStatus,
      terminal,
      sourceId: "system_output",
    });
    expect(lines[0][1]).not.toHaveProperty("status");
  },
);

test.each([
  [
    "a segment download failure",
    () => {
      const deps = buildDeps();
      deps.downloadAndNormalize.mockRejectedValue(
        new Error("Uploaded recording segment could not be downloaded."),
      );
      return deps;
    },
  ],
  [
    "a failed checkpoint write",
    () => {
      mockCheckpointWriteFails = true;
      return buildDeps();
    },
  ],
])("%s rejects without the provider failure log", async (_name, setup) => {
  mockRequestDiarization.mockResolvedValue(twoSpeakerDiarizationResult());
  await expect(runSource({ deps: setup() })).rejects.toThrow(Error);
  expect(failureLines()).toHaveLength(0);
  expect(inputFailureLines()).toHaveLength(0);
});

test.each([
  [
    "an ffmpeg failure building the provider input",
    () => {
      mockFailingOutputSuffix = "diarization-input.mp3";
      return buildDeps();
    },
  ],
  [
    "an ffprobe rejection on an original",
    () => {
      const deps = buildDeps();
      deps.probeDurationSeconds.mockRejectedValue(
        new Error("synthetic ffprobe detail"),
      );
      return deps;
    },
  ],
])(
  "%s falls back in the same attempt without calling the provider",
  async (_name, setup) => {
    await expect(runSource({ deps: setup() })).resolves.toBeUndefined();
    expect(mockRequestDiarization).not.toHaveBeenCalled();
    expect(failureLines()).toHaveLength(0);
    const lines = inputFailureLines();
    expect(lines).toHaveLength(1);
    expect(lines[0][1]).toEqual({
      uploadId: "upload-1",
      sourceId: "system_output",
      errorClass: "Error",
    });
    expect(JSON.stringify(lines)).not.toContain("synthetic");
  },
);

test("a provider input file that cannot be opened falls back as an input failure", async () => {
  mockRequestDiarization.mockRejectedValue(
    Object.assign(new Error("synthetic open detail"), { code: "ENOENT" }),
  );
  await expect(runSource()).resolves.toBeUndefined();
  expect(failureLines()).toHaveLength(0);
  expect(inputFailureLines()).toHaveLength(1);
});

const schemaError = () => {
  const parsed = z.object({ id: z.string() }).safeParse({});
  if (parsed.success) throw new Error("expected a schema failure");
  return parsed.error;
};

test.each([
  [
    "a network failure",
    () => new TypeError("synthetic fetch detail"),
    "TypeError",
  ],
  [
    "a timeout",
    // Jest's node environment hands out DOMException from another realm, so
    // it fails instanceof Error here though it passes in production.
    () =>
      Object.assign(new Error("synthetic timeout detail"), {
        name: "TimeoutError",
      }),
    "TimeoutError",
  ],
  ["a schema failure", schemaError, "ZodError"],
  [
    "a result with no speaker labels",
    () => new MissingSpeakerLabelsError(),
    "MissingSpeakerLabelsError",
  ],
])(
  "%s falls back as a provider fault logging its cause class and no message",
  async (_name, cause, causeClass) => {
    mockRequestDiarization.mockRejectedValue(
      new DeepgramRequestError({ cause: cause() }),
    );
    await expect(runSource()).resolves.toBeUndefined();
    const lines = failureLines();
    expect(lines).toHaveLength(1);
    expect(lines[0][1]).toMatchObject({
      causeClass,
      terminal: false,
      providerStatus: undefined,
    });
    expect(JSON.stringify(lines)).not.toMatch(
      /synthetic|expected|Required|labels/,
    );
    expect(inputFailureLines()).toHaveLength(0);
    expect(mockStoredObjects.has(CHECKPOINT_KEY)).toBe(false);
    expect(markPersonalRecordingUploadSegmentProcessed).not.toHaveBeenCalled();
  },
);

const abortFrom = (controller: AbortController) => async () => {
  controller.abort();
  throw controller.signal.reason;
};

test.each([
  [
    "during input preparation",
    (controller: AbortController, deps: ReturnType<typeof buildDeps>) =>
      deps.probeDurationSeconds.mockImplementation(abortFrom(controller)),
  ],
  [
    "during the provider call",
    (controller: AbortController) =>
      mockRequestDiarization.mockImplementation(abortFrom(controller)),
  ],
])("a caller abort %s propagates unlogged", async (_name, setup) => {
  const controller = new AbortController();
  const deps = buildDeps();
  setup(controller, deps);
  const outcome = await runSource({ signal: controller.signal, deps }).catch(
    (error: unknown) => error,
  );
  expect(outcome).toBe(controller.signal.reason);
  expect(controller.signal.aborted).toBe(true);
  expect(failureLines()).toHaveLength(0);
  expect(inputFailureLines()).toHaveLength(0);
});

test("a silent source yields no turns and still marks its segments processed", async () => {
  mockRequestDiarization.mockResolvedValue({
    words: [],
    requestId: "request-1",
    audioSeconds: 2,
  });
  const result = await runSource();
  expect(result?.segments).toEqual([]);
  expect(markPersonalRecordingUploadSegmentProcessed).toHaveBeenCalledTimes(2);
  expect(failureLines()).toHaveLength(0);
});

test("the final attempt without a checkpoint leaves the source to the per-segment path", async () => {
  const deps = buildDeps();
  await expect(
    runSource({ allowProviderCall: false, deps }),
  ).resolves.toBeUndefined();
  expect(mockRequestDiarization).not.toHaveBeenCalled();
  expect(deps.downloadAndNormalize).not.toHaveBeenCalled();
  expect(markPersonalRecordingUploadSegmentProcessed).not.toHaveBeenCalled();
});

test("the final attempt reuses a saved checkpoint without calling the provider", async () => {
  mockStoredObjects.set(CHECKPOINT_KEY, JSON.stringify(savedCheckpoint()));
  const result = await runSource({ allowProviderCall: false });
  expect(mockRequestDiarization).not.toHaveBeenCalled();
  expect(result?.segments.map((s) => s.displayName)).toEqual(["Speaker 1"]);
  expect(failureLines()).toHaveLength(0);
});

const malformedCheckpoints: Array<[string, unknown]> = [
  ["turns missing", { ...savedCheckpoint(), turns: undefined }],
  ["turns not an array", { ...savedCheckpoint(), turns: "Hello" }],
  [
    "a turn missing startedAt",
    { ...savedCheckpoint(), turns: [{ speakerIndex: 1, text: "Hello" }] },
  ],
  ["a wrong version", { ...savedCheckpoint(), version: 2 }],
];

test.each(malformedCheckpoints)(
  "a checkpoint with %s is replaced by one provider call",
  async (_name, malformed) => {
    mockStoredObjects.set(CHECKPOINT_KEY, JSON.stringify(malformed));
    mockRequestDiarization.mockResolvedValue(twoSpeakerDiarizationResult());
    const result = await runSource();
    expect(mockRequestDiarization).toHaveBeenCalledTimes(1);
    expect(result?.segments.map((s) => s.displayName)).toEqual([
      "Speaker 1",
      "Speaker 2",
    ]);
    const saved: unknown = JSON.parse(
      mockStoredObjects.get(CHECKPOINT_KEY) ?? "{}",
    );
    expect(saved).toMatchObject({
      version: 1,
      requestId: twoSpeakerDiarizationResult().requestId,
      turns: [
        expect.objectContaining({ startedAt: expect.any(String) }),
        expect.objectContaining({ startedAt: expect.any(String) }),
      ],
    });
    expect(failureLines()).toHaveLength(0);
    expect(inputFailureLines()).toHaveLength(0);
  },
);

test("the final attempt with a malformed checkpoint leaves the source to the per-segment path", async () => {
  mockStoredObjects.set(
    CHECKPOINT_KEY,
    JSON.stringify({ ...savedCheckpoint(), turns: undefined }),
  );
  await expect(
    runSource({ allowProviderCall: false }),
  ).resolves.toBeUndefined();
  expect(mockRequestDiarization).not.toHaveBeenCalled();
  expect(errorSpy).not.toHaveBeenCalled();
});

// Each segment declares 1000 ms; boundaries come from the probed originals,
// and a probe that finds no duration falls back to the declared length.
test.each([
  [1, "2026-01-06T18:00:01.500Z"],
  [1.2, "2026-01-06T18:00:01.300Z"],
  [0, "2026-01-06T18:00:01.500Z"],
])(
  "with originals probing at %f s, a word at 1.5 s maps to %s",
  async (seconds, expected) => {
    probedSeconds = seconds;
    mockRequestDiarization.mockResolvedValue(wordAt(1.5));
    const result = await runSource();
    expect(result?.segments[0]?.startedAt).toBe(expected);
  },
);

test("the provider input re-encodes the original uploads, not the playback MP3s", async () => {
  mockRequestDiarization.mockResolvedValue(twoSpeakerDiarizationResult());
  const deps = buildDeps();
  await runSource({ deps });
  const run = mockFfmpegRuns.find((r) =>
    r.outputPath.endsWith("diarization-input.mp3"),
  );
  const expectedPaths = deps.downloadAndNormalize.mock.calls.map(([segment]) =>
    originalPath(segment),
  );
  expect(expectedPaths).toHaveLength(2);
  expect(run?.concatList?.split("\n")).toEqual(
    expectedPaths.map((p) => `file '${quoteFfmpegConcatPath(p)}'`),
  );
  expect(run?.outputOptions).not.toContain("copy");
  expect(deps.probeDurationSeconds.mock.calls.map(([p]) => p)).toEqual(
    expectedPaths,
  );
});

const lastedFor = (audioSeconds: number) => ({ ...wordAt(1.5), audioSeconds });
const unlabelledWord = { text: "there", startSeconds: 1.9, endSeconds: 2.2 };

// Two segments probing 30 s each means 60 s were sent to the provider.
test.each([
  ["10 s short falls back without a checkpoint", lastedFor(50), false],
  ["2 s short is within tolerance and proceeds", lastedFor(58), true],
  ["longer than sent proceeds", lastedFor(61), true],
  [
    "with only some speaker labels proceeds",
    { ...lastedFor(60), words: [...wordAt(1.5).words, unlabelledWord] },
    true,
  ],
])("a provider result %s", async (_name, diarization, proceeds) => {
  probedSeconds = 30;
  mockRequestDiarization.mockResolvedValue(diarization);
  const result = await runSource();
  expect(failureLines()).toHaveLength(0);
  if (proceeds) {
    expect(result?.segments).toHaveLength(1);
    expect(mockStoredObjects.has(CHECKPOINT_KEY)).toBe(true);
    expect(inputFailureLines()).toHaveLength(0);
    return;
  }
  expect(result).toBeUndefined();
  expect(mockStoredObjects.has(CHECKPOINT_KEY)).toBe(false);
  expect(markPersonalRecordingUploadSegmentProcessed).not.toHaveBeenCalled();
  const lines = inputFailureLines();
  expect(lines).toHaveLength(1);
  expect(lines[0][1]).toEqual({
    uploadId: "upload-1",
    sourceId: "system_output",
    errorClass: "Error",
  });
});

test.each([
  ["a non-system source", { kind: "owner_mic" as const }, true],
  ["the flag off", {}, false],
])(
  "%s returns undefined without calling the provider",
  async (_name, sourceOverride, enabled) => {
    mockIsDesktopDiarizationEnabled.mockResolvedValue(enabled);
    const deps = buildDeps();
    await expect(
      runSource({ source: { ...SYSTEM_SOURCE, ...sourceOverride }, deps }),
    ).resolves.toBeUndefined();
    expect(mockRequestDiarization).not.toHaveBeenCalled();
    expect(deps.downloadAndNormalize).not.toHaveBeenCalled();
  },
);
