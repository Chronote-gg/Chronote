/** @jest-environment node */
jest.mock("dotenv", () => ({ config: () => ({ parsed: {} }) }));
jest.mock("../../src/services/transcriptionService", () =>
  jest
    .requireActual("./recoveredDiscussionTranscription")
    .transcriptionServiceMock(),
);
jest.mock("../../src/services/recoveryTranscriptionProcessing", () => ({
  processRecoveryTranscript: jest.fn(async () => "Recovered discussion."),
}));
import { transcribeContentSnippet } from "../../src/services/transcriptionService";
import { processRecoveryTranscript } from "../../src/services/recoveryTranscriptionProcessing";
import {
  RECOVERY_QUEUE_RETRIES,
  RECOVERY_QUEUE_RETRY_DELAY_MS,
  readRecoveryContent,
  recoverTranscript,
  recoveryPcmBudget,
} from "../../src/services/meetingRecoveryContent";
import { pcmArtifact, recoveryFixture } from "./meetingRecoveryFixtures";

beforeEach(() => jest.clearAllMocks());

type FixtureOptions = NonNullable<Parameters<typeof recoveryFixture>[1]>;

async function recover(
  artifacts: FixtureOptions["artifacts"],
  context?: FixtureOptions["context"],
) {
  const f = await recoveryFixture("", {
    artifacts,
    context,
    transcript: (saved) => {
      saved.entries = [];
    },
  });
  const signal = new AbortController().signal;
  const content = await readRecoveryContent(f.claim.history, f.reader, signal);
  await recoverTranscript(content, f.reader, signal, (run) => run());
  return f;
}

test("recovery batches contiguous tiny artifacts without losing their PCM provenance", async () => {
  const pieces = Array.from({ length: 20 }, (_, index) =>
    Buffer.alloc(3840, index + 1),
  );
  const f = await recover(
    pieces.map((bytes, sequence) =>
      pcmArtifact("user:456", sequence, bytes, [
        { startOffsetMs: 5000 + sequence * 20, durationMs: 20 },
      ]),
    ),
  );
  expect(transcribeContentSnippet).toHaveBeenCalledTimes(1);
  const call = jest.mocked(transcribeContentSnippet).mock.calls[0];
  expect(call[1].timestamp).toBe(Date.parse(f.claim.history.timestamp) + 5000);
  expect(call[1].chunks).toEqual([Buffer.concat(pieces)]);
  const files = jest.mocked(processRecoveryTranscript).mock.calls[0][1];
  expect(files[0].transcriptCorrespondence).toEqual({
    kind: "pcm",
    spans: pieces.map((bytes, sequence) => ({
      sourceId: "user:456",
      sequence,
      startByte: 0,
      endByte: bytes.length,
    })),
  });
});

test("recovery does not bridge a gap or mix speakers across artifacts", async () => {
  await recover([
    pcmArtifact("user:456", 0, Buffer.alloc(76800, 1), [
      { startOffsetMs: 0, durationMs: 400 },
    ]),
    pcmArtifact("user:456", 1, Buffer.alloc(76800, 2), [
      { startOffsetMs: 800, durationMs: 400 },
    ]),
    pcmArtifact("user:789", 0, Buffer.alloc(76800, 3), [
      { startOffsetMs: 400, durationMs: 400 },
    ]),
  ]);
  expect(transcribeContentSnippet).toHaveBeenCalledTimes(3);
  expect(
    jest
      .mocked(transcribeContentSnippet)
      .mock.calls.map(([, snippet]) => snippet.chunks[0].length),
  ).toEqual([76800, 76800, 76800]);
});

test.each([false, true])(
  "saved transcript ranges preserve silence with acknowledged text %s",
  async (acknowledged) => {
    const f = await recoveryFixture("Saved speech.", {
      artifacts: [
        pcmArtifact("user:123", 0, Buffer.alloc(153600), [
          { startOffsetMs: 500, durationMs: 400 },
          { startOffsetMs: 1400, durationMs: 400 },
        ]),
      ],
      transcript: (saved) => {
        const correspondence = {
          kind: "pcm" as const,
          spans: [
            {
              sourceId: "user:123",
              sequence: 0,
              startByte: 0,
              endByte: 153600,
            },
          ],
        };
        saved.entries[0].correspondence = correspondence;
        if (acknowledged)
          saved.processing = {
            cleanup: "acknowledged",
            finalText: "Saved speech.",
            correspondence,
          };
      },
    });
    const signal = new AbortController().signal;
    const content = await readRecoveryContent(
      f.claim.history,
      f.reader,
      signal,
    );
    const { segments } = await recoverTranscript(
      content,
      f.reader,
      signal,
      (run) => run(),
    );
    const start = Date.parse(content.manifest.capture.captureStartedAt!);
    expect(segments[0]?.speechRangesMs).toEqual([
      { start: start + 500, end: start + 900 },
      { start: start + 1400, end: start + 1800 },
    ]);
  },
);

test("recovery keeps cross-artifact batches within the existing 30 second limit", async () => {
  await recover(
    [0, 1].map((sequence) =>
      pcmArtifact("user:456", sequence, Buffer.alloc(192000 * 20), [
        { startOffsetMs: sequence * 20000, durationMs: 20000 },
      ]),
    ),
  );
  expect(transcribeContentSnippet).toHaveBeenCalledTimes(2);
});

test.each(["saved", "omitted"])(
  "recovery does not bridge or replay a %s span between artifacts",
  async (kind) => {
    const f = await recoveryFixture("Saved speech.", {
      artifacts: [0, 1, 2].map((sequence) =>
        pcmArtifact("user:123", sequence, Buffer.alloc(76800, sequence + 1), [
          { startOffsetMs: sequence * 400, durationMs: 400 },
        ]),
      ),
      transcript: (saved) => {
        const correspondence = {
          kind: "pcm" as const,
          spans: [
            { sourceId: "user:123", sequence: 1, startByte: 0, endByte: 76800 },
          ],
        };
        if (kind === "saved") saved.entries[0].correspondence = correspondence;
        else {
          saved.entries = [];
          saved.omitted = correspondence;
        }
      },
    });
    const signal = new AbortController().signal;
    const content = await readRecoveryContent(
      f.claim.history,
      f.reader,
      signal,
    );
    await recoverTranscript(content, f.reader, signal, (run) => run());
    expect(transcribeContentSnippet).toHaveBeenCalledTimes(2);
    expect(
      jest
        .mocked(transcribeContentSnippet)
        .mock.calls.map(([, snippet]) => snippet.chunks[0][0]),
    ).toEqual([1, 3]);
  },
);

test.each(["missing", "cancelled"])(
  "a %s later slice releases the batch reservation without provider dispatch",
  async (failure) => {
    const f = await recoveryFixture("", {
      artifacts: [0, 1].map((sequence) =>
        pcmArtifact("user:456", sequence, Buffer.alloc(76800), [
          { startOffsetMs: sequence * 400, durationMs: 400 },
        ]),
      ),
      transcript: (saved) => {
        saved.entries = [];
      },
    });
    const controller = new AbortController();
    const content = await readRecoveryContent(
      f.claim.history,
      f.reader,
      controller.signal,
    );
    const read = f.reader.readVerifiedObject;
    let reads = 0;
    jest
      .spyOn(f.reader, "readVerifiedObject")
      .mockImplementation(async (...args) => {
        if (++reads === 2) {
          if (failure === "cancelled") {
            controller.abort();
            controller.signal.throwIfAborted();
          }
          return undefined;
        }
        return read(...args);
      });
    const before = recoveryPcmBudget.snapshot().reservedBytes;
    await expect(
      recoverTranscript(content, f.reader, controller.signal, (run) => run()),
    ).rejects.toThrow();
    expect(recoveryPcmBudget.snapshot().reservedBytes).toBe(before);
    expect(transcribeContentSnippet).not.toHaveBeenCalled();
  },
);

const sliverRecording = () => [
  pcmArtifact("user:456", 0, Buffer.alloc(192 * 1000, 1), [
    { startOffsetMs: 0, durationMs: 1000 },
  ]),
  pcmArtifact("user:456", 1, Buffer.alloc(192 * 18, 2), [
    { startOffsetMs: 5000, durationMs: 18 },
  ]),
  pcmArtifact("user:789", 0, Buffer.alloc(192 * 1000, 3), [
    { startOffsetMs: 2000, durationMs: 1000 },
  ]),
];

test.each([
  { minimum: 0.01, sent: [1, 2, 3] },
  { minimum: 5, sent: [1, 3] },
])(
  "a saved minimum of $minimum s lowers but never raises the recovery floor",
  async ({ minimum, sent }) => {
    const transcribe = jest.mocked(transcribeContentSnippet);
    await recover(sliverRecording(), (context) => {
      if (context.settings.availability === "available")
        context.settings.value.transcription.minSnippetSeconds = minimum;
    });
    expect(
      transcribe.mock.calls.map(([, snippet]) => snippet.chunks[0][0]),
    ).toEqual(sent);
  },
);

test.each([
  { refusals: 2, completes: true },
  { refusals: RECOVERY_QUEUE_RETRIES + 1, completes: false },
])(
  "a piece the queue refuses $refusals times is retried within the attempt",
  async ({ refusals, completes }) => {
    const transcribe = jest.mocked(transcribeContentSnippet);
    for (let refusal = 0; refusal < refusals; refusal++)
      transcribe.mockResolvedValueOnce({
        status: "failed",
        reason: "queue_rejected",
      });
    const wait = jest
      .spyOn(
        jest.requireActual<typeof import("node:timers/promises")>(
          "node:timers/promises",
        ),
        "setTimeout",
      )
      .mockResolvedValue(undefined);
    try {
      const run = recover(sliverRecording().slice(0, 1));
      await (completes
        ? expect(run).resolves.toBeDefined()
        : expect(run).rejects.toThrow("Recovery transcription failed"));
      expect(wait).toHaveBeenCalledTimes(
        Math.min(refusals, RECOVERY_QUEUE_RETRIES),
      );
      expect(wait).toHaveBeenCalledWith(
        RECOVERY_QUEUE_RETRY_DELAY_MS,
        undefined,
        { signal: expect.any(AbortSignal) },
      );
    } finally {
      wait.mockRestore();
    }
  },
);

test("recovery never sends a piece under the live minimum and still transcribes the rest", async () => {
  const minimumBytes = 192 * 300;
  const transcribe = jest.mocked(transcribeContentSnippet);
  // The provider rejects a sliver as corrupt audio on every attempt.
  transcribe.mockImplementation(async (_input, snippet) =>
    snippet.chunks[0].length <= minimumBytes
      ? { status: "failed", reason: "transcription_error" }
      : { status: "succeeded", text: "Recovered discussion." },
  );
  await recover(sliverRecording());
  expect(
    transcribe.mock.calls.map(([, snippet]) => snippet.chunks[0][0]),
  ).toEqual([1, 3]);
  const files = jest.mocked(processRecoveryTranscript).mock.calls[0][1];
  expect(files).toHaveLength(2);
});

test("unknown PCM coverage is not batched or submitted", async () => {
  const artifact = pcmArtifact("user:456", 0, Buffer.alloc(3840), [
    { startOffsetMs: 0, durationMs: 20 },
  ]);
  artifact.coverage = { kind: "unknown" };
  await expect(recover([artifact])).rejects.toThrow(
    "Unsupported or unaligned PCM checkpoint",
  );
  expect(transcribeContentSnippet).not.toHaveBeenCalled();
});

test("batched recovery retains speech around a short group the VAD skips", async () => {
  const transcribe = jest.mocked(transcribeContentSnippet);
  transcribe
    .mockResolvedValueOnce({ status: "succeeded", text: "First speech." })
    .mockResolvedValueOnce({ status: "succeeded", text: "Second speech." })
    .mockResolvedValueOnce({
      status: "skipped",
      reason: "non_speech",
      coverage: {
        pcmSha256: "sample",
        audioBytes: 69120,
        policyFingerprint: "policy",
      },
    })
    .mockResolvedValueOnce({ status: "succeeded", text: "Last speech." });
  let sequence = 0;
  await recover(
    [5, 5, 3, 7].flatMap((count, group) =>
      Array.from({ length: count }, (_, index) =>
        pcmArtifact("user:456", sequence++, Buffer.alloc(23040), [
          { startOffsetMs: group * 1000 + index * 120, durationMs: 120 },
        ]),
      ),
    ),
  );
  expect(
    transcribe.mock.calls.map(([, snippet]) => snippet.chunks[0].length),
  ).toEqual([115200, 115200, 69120, 161280]);
  const files = jest.mocked(processRecoveryTranscript).mock.calls[0][1];
  expect(files.map((file) => file.transcript)).toEqual([
    "First speech.",
    "Second speech.",
    "Last speech.",
  ]);
});
