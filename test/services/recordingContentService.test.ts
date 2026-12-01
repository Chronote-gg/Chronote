/** @jest-environment node */
import { config } from "../../src/services/configService";
import { fixture } from "../helpers/recordingContentFixture";
import { readTestTranscript } from "../fixtures/settledTranscriptCheckpoints";
import { loadCheckpointCapture } from "../fixtures/checkpointCaptureModules";

import {
  subscribeToUserVoice,
  userStartTalking,
  userStopTalking,
  clearSnippetTimer,
  startProcessingSnippet,
  stopRecordingCapture,
  waitForCaptureStreamSettlement,
} from "../../src/audio";
import { compileTranscriptions } from "../../src/services/transcriptCompilationService";
import { cleanupContentTranscription } from "../../src/services/transcriptionCleanupService";

import {
  transcribeSnippet,
  transcribeContentSnippet,
} from "../../src/services/transcriptionService";
import { recoverTranscript } from "../../src/services/meetingRecoveryContent";
import { recoveryFixture } from "./meetingRecoveryFixtures";
import { PassThrough } from "node:stream";
import { transcriptionLanguageSchema } from "../../src/config/transcriptionLanguage";
import {
  startRecordingContentCheckpoint,
  checkpointCompletedTranscription,
  checkpointRecordingContext,
  captureRecordingTranscriptScope,
  guardRecordingFinalization,
} from "../../src/services/recordingContentService";
import {
  savedPromptSchema,
  snapshotRecordingPrompt,
} from "../../src/services/savedRecordingPrompt";
import { collectMeetingContext } from "../../src/services/contextService";
import {
  generationContextSchema,
  completedTranscriptionSchema,
  savedRecordingSettingsSchema,
} from "../../src/types/recordingContent";
import type { CheckpointArtifactInput } from "../../src/types/recordingCheckpoint";
import { z } from "zod";
import { autoCompletionPolicySchema } from "../../src/types/meetingCompletionPolicy";
import { speechDetectionModeSchema } from "../../src/config/speechDetection";
import { transcriptCorrespondenceSchema } from "../../src/types/transcriptCorrespondence";

test("each accepted delta carries only newly settled evidence, including across a refused enqueue", async () => {
  const { meeting, artifacts } = await fixture();
  startRecordingContentCheckpoint(meeting);
  await meeting.recordingContentTask;
  const makeFile = (timestamp: number, transcript: string) => ({
    userId: "speaker",
    timestamp,
    transcript,
    processing: false,
    audioOnlyProcessing: false,
  });
  const first = makeFile(2000, "First settled snippet");
  const second = makeFile(3000, "Second settled snippet");
  const third = makeFile(4000, "Third settled snippet");
  const capture = meeting.recordingCapture!;
  const queueContent = capture.queueContent.bind(capture);
  let refuseDelta = false;
  capture.queueContent = (item) =>
    item.kind === "transcription_delta" && refuseDelta
      ? false
      : queueContent(item);

  meeting.audioData.audioFiles.push(first);
  checkpointCompletedTranscription(meeting, undefined, [first]);
  refuseDelta = true;
  meeting.audioData.audioFiles.push(second);
  checkpointCompletedTranscription(meeting, undefined, [second]);
  refuseDelta = false;
  meeting.audioData.audioFiles.push(third);
  checkpointCompletedTranscription(meeting, undefined, [third]);
  checkpointCompletedTranscription(meeting);

  const batches = artifacts
    .filter(({ kind }) => kind === "transcription_delta")
    .map(({ bytes }) =>
      completedTranscriptionSchema.parse(
        JSON.parse(Buffer.from(bytes).toString()),
      ),
    );
  expect(batches.map(({ entries }) => entries.map(({ text }) => text))).toEqual(
    [[first.transcript], [second.transcript, third.transcript]],
  );
  expect(
    (await readTestTranscript(artifacts)).entries.map(({ text }) => text),
  ).toEqual([first.transcript, second.transcript, third.transcript]);
});

test("completedTranscriptionCheckpointSurvivesWithoutFinalization", async () => {
  const { meeting, artifacts } = await fixture();
  startRecordingContentCheckpoint(meeting);
  await meeting.recordingContentTask;
  meeting.audioData.audioFiles.push({
    userId: "speaker",
    timestamp: 2000,
    transcript: "Usable generated speech",
    processing: false,
    audioOnlyProcessing: false,
  });
  checkpointCompletedTranscription(meeting);
  const payload = completedTranscriptionSchema.parse(
    JSON.parse(Buffer.from(artifacts.at(-1)!.bytes).toString()),
  );
  expect(payload.entries[0].text).toBe("Usable generated speech");
  expect(payload.capture.channelId).toBe("voice");
  expect(meeting.channelId).toBe("separate-notes");
  expect(meeting.textChannel.id).toBe("separate-notes");
  expect(payload.capture.requested).toEqual({
    transcribeMeeting: true,
    generateNotes: true,
  });
});

test.each([undefined, "synthetic-notes"])(
  "a checkpoint leaves provisional speech unpublished with notes worker %s",
  async (notesWorker) => {
    const { meeting, artifacts } = await fixture();
    const previous = config.storage.notesFinishFunction;
    config.storage.notesFinishFunction = notesWorker;
    try {
      startRecordingContentCheckpoint(meeting);
      await meeting.recordingContentTask;
      const file = {
        userId: "speaker",
        timestamp: 2000,
        transcript: "Unconfirmed fast speech",
        processing: true,
        audioOnlyProcessing: false,
      };
      meeting.audioData.audioFiles.push(file);
      checkpointCompletedTranscription(meeting);
      expect(artifacts.some(({ kind }) => kind === "transcription_delta")).toBe(
        false,
      );
      file.transcript = "Authoritative slow speech";
      file.processing = false;
      checkpointCompletedTranscription(meeting);
      const payload = completedTranscriptionSchema.parse(
        JSON.parse(Buffer.from(artifacts.at(-1)!.bytes).toString()),
      );
      expect(payload.entries.map(({ text }) => text)).toEqual([
        "Authoritative slow speech",
      ]);
    } finally {
      config.storage.notesFinishFunction = previous;
    }
  },
);

test("later model/context changes cannot rewrite original generation settings", async () => {
  const { meeting, artifacts } = await fixture();
  startRecordingContentCheckpoint(meeting);
  await meeting.recordingContentTask;
  const before = generationContextSchema.parse(
    JSON.parse(Buffer.from(artifacts.at(-1)!.bytes).toString()),
  );
  meeting.runtimeConfig!.modelChoices = { notes: "changed-later" };
  jest.mocked(collectMeetingContext).mockResolvedValueOnce({
    availability: "available",
    data: { serverContext: "changed history" },
  });
  checkpointRecordingContext(meeting);
  const after = generationContextSchema.parse(
    JSON.parse(Buffer.from(artifacts.at(-1)!.bytes).toString()),
  );
  expect(after.settings).toEqual(before.settings);
  expect(after.context).toEqual(before.context);
  expect(after.prompts.notes).toMatchObject({
    availability: "available",
    value: { version: 11 },
  });
  expect(() =>
    generationContextSchema.parse({
      ...after,
      connection: { secret: "forbidden" },
    }),
  ).toThrow();
});

// origin/master's strict schemas before the simplification
// (src/types/recordingContent.ts), so a key the previous worker rejects fails here.
const n = z.number().finite();
const master = (shape: z.ZodRawShape) => z.object(shape).strict();
const masterModel = master({
  model: z.string().min(1),
  provider: z.literal("openai"),
  params: master({
    temperature: n.optional(),
    reasoning_effort: z
      .enum(["none", "minimal", "low", "medium", "high", "xhigh", "max"])
      .optional(),
    verbosity: z.enum(["low", "medium", "high"]).optional(),
  }),
});
const [secs, bytes] = [n.int().min(1).max(7200), n.int().min(1).max(26214400)];
const masterFinalPass = master({
  maxSnippetMilliseconds: n.int().min(1).max(7_200_000),
  chunkSeconds: secs,
  maxRequestBytes: bytes,
  targetMaxChunkBytes: bytes,
  segmentBatchMaxChars: n.int().min(1).max(1_000_000),
  minConfidence: n.min(0).max(1),
  maxDropRatio: n.min(0).max(1),
  maxChangeRatio: n.min(0).max(1),
  previousTailChars: n.int().min(0).max(1_000_000),
  minChunkSeconds: secs,
  estimatedMp3BytesPerSecond: bytes,
  repeatWindowSeconds: secs,
}).refine(
  (v) =>
    v.minChunkSeconds <= v.chunkSeconds &&
    v.targetMaxChunkBytes <= v.maxRequestBytes &&
    v.minChunkSeconds * v.estimatedMp3BytesPerSecond <= v.targetMaxChunkBytes,
);
const numbers = (...keys: string[]) =>
  Object.fromEntries(keys.map((key) => [key, n]));
const flags = (...keys: string[]) =>
  Object.fromEntries(keys.map((key) => [key, z.boolean()]));
const preSimplificationSettings = master({
  autoCompletion: autoCompletionPolicySchema.optional(),
  processing: master({
    cleanupMinimumRetainedLineRatio: n.min(0).max(1),
    finalPass: masterFinalPass,
  }).optional(),
  models: master({
    notes: masterModel,
    meetingSummary: masterModel,
    transcription: masterModel,
    transcriptionCleanup: masterModel,
    transcriptionCoalesce: masterModel,
  }),
  transcription: master({
    speechDetectionMode: speechDetectionModeSchema.default("off"),
    language: transcriptionLanguageSchema.default("en"),
    ...flags("suppressionEnabled", "promptEchoEnabled", "voteEnabled"),
    ...flags("fastFinalizationEnabled", "interjectionEnabled"),
    ...flags("finalPassEnabled"),
    ...numbers("suppressionHardSilenceDbfs", "suppressionRateMaxSeconds"),
    ...numbers("suppressionRateMinWords", "suppressionRateMinSyllables"),
    ...numbers("suppressionRateMaxSyllablesPerSecond", "fastSilenceMs"),
    ...numbers("slowSilenceMs", "minSnippetSeconds", "maxSnippetMs"),
    ...numbers("interjectionMinSpeakerSeconds"),
    noiseGate: master({
      ...flags("enabled", "applyToFast", "applyToSlow"),
      ...numbers("windowMs", "peakDbfs", "minActiveWindows"),
      ...numbers("minPeakAboveNoiseDb"),
    }),
  }),
  dictionary: master(
    numbers("maxEntries", "maxCharsTranscription", "maxCharsContext"),
  ),
  premiumTranscription: master(flags("enabled", "cleanupEnabled")),
  visionCaptions: master({
    ...flags("enabled"),
    ...numbers("maxImages", "maxTotalChars"),
  }),
  notes: master({
    ...flags("longStoryTestMode", "contextTestMode", "enableMemory"),
    ...numbers("longStoryTargetChars", "memoryDepth", "maxContextLength"),
  }),
});
const masterPrompt = z
  .union([
    master({ availability: z.literal("unavailable") }),
    master({ availability: z.literal("available"), value: savedPromptSchema }),
  ])
  .optional();
const preSimplificationPrompts = master(
  Object.fromEntries(
    [
      "notes",
      "summary",
      "transcription",
      "cleanup",
      "coalesce",
      "finalPass",
    ].map((key) => [key, masterPrompt]),
  ),
);
const preSimplificationProcessing = master({
  finalPass: z.enum(["acknowledged", "fallback", "disabled", "not_applicable"]),
  cleanup: z.enum(["acknowledged", "fallback", "disabled"]),
  finalText: z.string(),
  correspondence: transcriptCorrespondenceSchema.optional(),
  supplementalEntries: z.literal(true).optional(),
});

test("new recordings stay finishable by a pre-simplification worker", async () => {
  const { meeting, artifacts } = await fixture();
  startRecordingContentCheckpoint(meeting);
  await meeting.recordingContentTask;
  const context = generationContextSchema.parse(
    JSON.parse(Buffer.from(artifacts.at(-1)!.bytes).toString()),
  );
  if (context.settings.availability !== "available")
    throw new Error("Original recording settings unavailable");
  preSimplificationSettings.parse(context.settings.value);
  preSimplificationPrompts.parse(context.prompts);
  meeting.audioData.audioFiles.push({
    userId: "speaker",
    timestamp: 2000,
    transcript: "Usable generated speech",
    processing: false,
    audioOnlyProcessing: false,
  });
  checkpointCompletedTranscription(meeting, {
    cleanup: "disabled",
    finalText: "Usable generated speech",
  });
  const transcript = completedTranscriptionSchema.parse(
    JSON.parse(Buffer.from(artifacts.at(-1)!.bytes).toString()),
  );
  preSimplificationProcessing.parse(transcript.processing);
});

test("older recording shapes still parse", async () => {
  const { meeting, artifacts } = await fixture();
  startRecordingContentCheckpoint(meeting);
  await meeting.recordingContentTask;
  const payload = generationContextSchema.parse(
    JSON.parse(Buffer.from(artifacts.at(-1)!.bytes).toString()),
  );
  if (payload.settings.availability !== "available")
    throw new Error("Original recording settings unavailable");
  const saved = payload.settings.value;
  const { speechDetectionMode, ...withoutMode } = saved.transcription;
  expect(speechDetectionMode).toBe("enforce");
  const legacySettings = savedRecordingSettingsSchema.parse({
    ...saved,
    models: { ...saved.models, transcriptionCoalesce: saved.models.notes },
    processing: {
      ...saved.processing,
      finalPass: { chunkSeconds: 300, repeatWindowSeconds: 180 },
    },
    transcription: {
      ...withoutMode,
      language: "en",
      promptEchoEnabled: true,
      voteEnabled: true,
      finalPassEnabled: true,
    },
  });
  expect(legacySettings.transcription.speechDetectionMode).toBe("off");
  expect(
    completedTranscriptionSchema.parse({
      schemaVersion: 1,
      kind: "completed_transcription",
      capture: payload.capture,
      capturedAt: payload.capturedAt,
      processing: {
        finalPass: "acknowledged",
        cleanup: "disabled",
        finalText: "Saved before the simplification.",
      },
      entries: [],
    }).processing?.finalText,
  ).toBe("Saved before the simplification.");
});

test("disabled generation does not fetch unused templates", async () => {
  jest.mocked(snapshotRecordingPrompt).mockClear();
  const { meeting } = await fixture(false);
  startRecordingContentCheckpoint(meeting);
  await meeting.recordingContentTask;
  expect(snapshotRecordingPrompt).not.toHaveBeenCalled();
});

test("late usable transcript caller publishes after PCM completion without changing capture facts", async () => {
  const {
    directory,
    removeDirectory,
    createRecordingCheckpointCapture,
    createRecordingCheckpointService,
    createMockMeetingHistoryTransitionRepository,
    history,
  } = await loadCheckpointCapture("late-content-");
  const { meeting } = await fixture();
  const controller = new AbortController();
  meeting.ownershipSignal = controller.signal;
  const row = {
    ...history,
    guildId: meeting.guildId,
    channelId: meeting.voiceChannel.id,
    meetingId: meeting.meetingId,
    channelId_timestamp: meeting.reservation!.historyKey!.channelId_timestamp,
    timestamp: new Date(1000).toISOString(),
    ownerInstanceId: "owner",
    executionVersion: 1,
    status: "in_progress" as const,
  };
  const repository = createMockMeetingHistoryTransitionRepository(
    new Map([[meeting.guildId, [row]]]),
    new Map([
      [
        meeting.guildId,
        {
          guildId: meeting.guildId,
          meetingId: meeting.meetingId,
          ownerInstanceId: "owner",
          executionVersion: 1,
          voiceOperationAttemptId: "voice",
          sessionMode: "meeting",
          voiceChannelId: meeting.voiceChannel.id,
          textChannelId: meeting.textChannel.id,
          isAutoRecording: false,
          leaseExpiresAt: Math.floor(Date.now() / 1000) + 120,
          createdAt: row.timestamp,
          updatedAt: row.timestamp,
          expiresAt: 0,
        },
      ],
    ]),
  );
  const objects = new Map<string, Buffer>();
  const producer = createRecordingCheckpointService({
    repository,
    objects: {
      upload: async (key, bytes) => {
        if (!objects.has(key)) objects.set(key, Buffer.from(bytes));
        return key;
      },
      read: async (key) => objects.get(key),
    },
  }).createProducerSession();
  let audioCommits = 0;
  meeting.recordingCapture = createRecordingCheckpointCapture({
    directory,
    startedAt: 2000,
    signal: controller.signal,
    commit: async (artifacts, signal) => {
      if (artifacts.some((artifact) => artifact.kind === "audio")) {
        audioCommits++;
        checkpointRecordingContext(meeting);
      }
      return (
        (
          await producer.appendArtifactsRecordingCheckpoint(
            meeting,
            [...artifacts],
            signal,
          )
        ).kind === "committed"
      );
    },
    stopCapture: jest.fn(),
  });
  try {
    meeting.recordingCaptureState = {
      kind: "capturing",
      startedAt: new Date(2000).toISOString(),
    };
    startRecordingContentCheckpoint(meeting);
    await meeting.recordingContentTask;
    expect(await meeting.recordingCapture.drainContent()).toBe(true);
    meeting.recordingCapture.push("user:speaker", Buffer.alloc(3840), 2000);
    const complete = {
      kind: "complete" as const,
      startedAt: new Date(2000).toISOString(),
      endedAt: new Date(3000).toISOString(),
    };
    meeting.recordingCaptureState = complete;
    expect(await meeting.recordingCapture.finish()).toBe(true);
    expect(audioCommits).toBe(1);
    const audioPointer = meeting.recordingCheckpoint!;
    meeting.audioData.audioFiles.push({
      userId: "speaker",
      timestamp: 2000,
      transcript: "Late usable speech",
      processing: false,
      audioOnlyProcessing: false,
    });
    checkpointCompletedTranscription(meeting);
    expect(await meeting.recordingCapture.drainContent()).toBe(true);
    const verified = await producer.read(meeting.recordingCheckpoint!);
    expect(verified.manifest.captureState).toEqual(complete);
    expect(verified.manifest.capture.channelId).toBe("voice");
    for (const artifact of verified.verified.filter(
      (item) => item.kind !== "audio",
    )) {
      expect(
        JSON.parse(objects.get(artifact.object.key)!.toString()).capture
          .channelId,
      ).toBe("voice");
    }
    expect(row.channelId).toBe("voice");
    expect(meeting.channelId).toBe("separate-notes");
    expect(meeting.textChannel.id).toBe("separate-notes");
    expect(meeting.recordingCheckpoint!.capture).toEqual(audioPointer.capture);
    const text = verified.verified
      .filter((artifact) => artifact.kind === "transcription_delta")
      .at(-1)!;
    expect(
      JSON.parse(objects.get(text.object.key)!.toString()).entries[0].text,
    ).toBe("Late usable speech");
    const finalPointer = meeting.recordingCheckpoint;
    controller.abort();
    checkpointCompletedTranscription(meeting);
    await meeting.recordingCapture.settled();
    expect(meeting.recordingCheckpoint).toBe(finalPointer);
    meeting.recordingCapture.releaseSettledBuffers();
  } finally {
    meeting.recordingCapture.fence();
    await meeting.recordingCapture.settled();
    meeting.recordingCapture.releaseSettledBuffers();
    removeDirectory();
  }
});

test("snapshot settlement waits for every real lookup even when context fails first", async () => {
  const { meeting } = await fixture();
  jest
    .mocked(collectMeetingContext)
    .mockRejectedValueOnce(new Error("generated context unavailable"));
  let complete!: () => void;
  jest.mocked(snapshotRecordingPrompt).mockImplementationOnce(
    (name, label) =>
      new Promise((resolve) => {
        complete = () =>
          resolve({
            name,
            type: "chat",
            label,
            version: 1,
            template: [{ role: "user", content: "{{transcript}}" }],
          });
      }),
  );
  startRecordingContentCheckpoint(meeting);
  let settled = false;
  void meeting.recordingContentTask!.then(() => {
    settled = true;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(settled).toBe(false);
  complete();
  await meeting.recordingContentTask;
  expect(settled).toBe(true);
});

test("selected fast prefix keeps its own byte receipt after full slow failure", async () => {
  const { meeting, artifacts } = await fixture();
  startRecordingContentCheckpoint(meeting);
  await meeting.recordingContentTask;
  const prefix = {
    kind: "pcm" as const,
    spans: [
      { sourceId: "user:speaker", sequence: 0, startByte: 0, endByte: 3840 },
    ],
  };
  meeting.audioData.audioFiles.push({
    userId: "speaker",
    timestamp: 2000,
    transcript: "retained prefix",
    transcriptCorrespondence: prefix,
    fastTranscripts: [
      {
        revision: 1,
        text: "retained prefix",
        createdAt: new Date().toISOString(),
        correspondence: prefix,
      },
    ],
    transcriptionFailed: true,
    processing: false,
    audioOnlyProcessing: false,
  });
  checkpointCompletedTranscription(meeting);
  const payload = completedTranscriptionSchema.parse(
    JSON.parse(Buffer.from(artifacts.at(-1)!.bytes).toString()),
  );
  expect(payload.entries).toHaveLength(1);
  expect(payload.entries[0]).toMatchObject({
    text: "retained prefix",
    correspondence: prefix,
  });
});

test.each([false, true])(
  "selected terminal empty disposition survives finalText=%s",
  async (finalized) => {
    const { meeting, artifacts } = await fixture();
    startRecordingContentCheckpoint(meeting);
    await meeting.recordingContentTask;
    const omitted = {
      kind: "pcm" as const,
      spans: [
        { sourceId: "user:speaker", sequence: 0, startByte: 0, endByte: 3840 },
      ],
    };
    meeting.audioData.audioFiles.push({
      userId: "speaker",
      timestamp: 2000,
      slowTranscript: "",
      transcript: "",
      terminalOmission: omitted,
      processing: false,
      audioOnlyProcessing: false,
    });
    if (finalized)
      captureRecordingTranscriptScope(meeting, meeting.audioData.audioFiles);
    checkpointCompletedTranscription(
      meeting,
      finalized ? { cleanup: "disabled", finalText: "" } : undefined,
    );
    const payload = completedTranscriptionSchema.parse(
      JSON.parse(Buffer.from(artifacts.at(-1)!.bytes).toString()),
    );
    expect(payload.entries).toEqual([]);
    expect(payload.omitted).toEqual(omitted);
    if (finalized)
      expect(payload.processing).toEqual({
        finalPass: "disabled",
        cleanup: "disabled",
        finalText: "",
        correspondence: omitted,
      });
  },
);

test("failed finalization keeps immutable pre-pass baseline and sole late text evidence", async () => {
  const { meeting, artifacts } = await fixture();
  startRecordingContentCheckpoint(meeting);
  await meeting.recordingContentTask;
  const baseline = {
    userId: "speaker",
    timestamp: 2000,
    transcript: "Original pre-pass words",
    transcriptCorrespondence: {
      kind: "pcm" as const,
      spans: [
        { sourceId: "user:speaker", sequence: 0, startByte: 0, endByte: 3840 },
      ],
    },
    processing: false,
    audioOnlyProcessing: false,
  };
  meeting.audioData.audioFiles.push(baseline);
  checkpointCompletedTranscription(meeting);
  const pending = {
    ...baseline,
    timestamp: 2500,
    transcript: "Provisional speech still running at finalization",
    processing: true,
  };
  meeting.audioData.audioFiles.push(pending);
  guardRecordingFinalization(meeting);
  Object.assign(baseline, { transcript: "Mutated finalized words" });
  const before = artifacts.length;
  checkpointCompletedTranscription(meeting);
  expect(artifacts).toHaveLength(before);
  const late = {
    userId: "speaker",
    timestamp: 3000,
    source: "chat_tts" as const,
    transcript: "Sole late TTS text",
    transcriptCorrespondence: { kind: "text_only" as const },
    processing: false,
    audioOnlyProcessing: false,
  };
  meeting.audioData.audioFiles.push(late);
  checkpointCompletedTranscription(meeting);
  expect(
    (await readTestTranscript(artifacts)).entries.map((entry) => entry.text),
  ).toEqual(["Original pre-pass words", "Sole late TTS text"]);
  expect((await readTestTranscript(artifacts)).processing).toBeUndefined();
  Object.assign(late, { transcript: "Later mutable output" });
  checkpointCompletedTranscription(meeting);
  expect(
    (await readTestTranscript(artifacts)).entries.map((entry) => entry.text),
  ).toEqual(["Original pre-pass words", "Sole late TTS text"]);
  pending.transcript = "Settled while finalization was running";
  pending.processing = false;
  checkpointCompletedTranscription(meeting);
  expect(
    (await readTestTranscript(artifacts)).entries.map((entry) => entry.text),
  ).toEqual([
    "Original pre-pass words",
    "Settled while finalization was running",
    "Sole late TTS text",
  ]);
});
test.each(["pcm", "text_only"] as const)(
  "acknowledged aggregate cannot widen or regress when late %s input arrives",
  async (kind) => {
    const { meeting, artifacts } = await fixture();
    startRecordingContentCheckpoint(meeting);
    await meeting.recordingContentTask;
    const first = {
      userId: "speaker",
      timestamp: 2000,
      transcript: "Compile input",
      transcriptCorrespondence: {
        kind: "pcm" as const,
        spans: [
          {
            sourceId: "user:speaker",
            sequence: 0,
            startByte: 0,
            endByte: 3840,
          },
        ],
      },
      processing: false,
      audioOnlyProcessing: false,
    };
    meeting.audioData.audioFiles.push(first);
    guardRecordingFinalization(meeting);
    captureRecordingTranscriptScope(meeting, [first]);
    meeting.audioData.audioFiles.push({
      userId: "speaker",
      timestamp: 3000,
      transcript: "Late cleanup input",
      transcriptCorrespondence:
        kind === "text_only"
          ? { kind }
          : {
              kind,
              spans: [
                {
                  sourceId: "user:speaker",
                  sequence: 0,
                  startByte: 3840,
                  endByte: 7680,
                },
              ],
            },
      processing: false,
      audioOnlyProcessing: false,
    });
    checkpointCompletedTranscription(meeting, {
      cleanup: "acknowledged",
      finalText: "  exact aggregate\n",
    });
    const result = await readTestTranscript(artifacts);
    expect(result.processing).toEqual({
      finalPass: "disabled",
      cleanup: "acknowledged",
      finalText: "  exact aggregate\n",
      correspondence: first.transcriptCorrespondence,
      supplementalEntries: true,
    });
    checkpointCompletedTranscription(meeting);
    expect((await readTestTranscript(artifacts)).processing).toEqual(
      result.processing,
    );
    expect(
      (await readTestTranscript(artifacts)).entries.map((entry) => entry.text),
    ).toEqual(["Compile input", "Late cleanup input"]);
  },
);

test.each(["failed", "skipped"] as const)(
  "actual receiver checkpoint preserves finalized %s disposition during recovery",
  async (status) => {
    jest.useFakeTimers();
    jest.setSystemTime(2000);
    const { meeting, artifacts } = await fixture();
    const { createRecordingCheckpointCapture } =
      await import("../../src/services/recordingCheckpointCapture");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const directory = mkdtempSync(path.join(tmpdir(), "mapped-producer-"));
    const pcm: CheckpointArtifactInput[] = [];
    meeting.audioData.currentSnippets = new Map();
    const stream = new PassThrough();
    Object.assign(meeting, {
      connection: {
        state: { status: "ready" },
        receiver: {
          packetDiagnostics: new WeakMap(),
          subscriptions: new Map(),
          subscribe: () => stream,
        },
      },
      captureAudio: true,
      startTime: new Date(2000),
    });
    meeting.recordingCapture = createRecordingCheckpointCapture({
      directory,
      startedAt: 2000,
      signal: meeting.ownershipSignal!,
      commit: async (items) => {
        pcm.push(...items);
        return true;
      },
      stopCapture: jest.fn(),
    });
    // Keep generated context artifacts visible while the real capture queues publication.
    const queueContent = meeting.recordingCapture.queueContent.bind(
      meeting.recordingCapture,
    );
    meeting.recordingCapture.queueContent = (item) => {
      artifacts.push(item);
      return queueContent(item);
    };
    let resolveFast!: (result: {
      status: "succeeded";
      text: string;
      admission: { kind: "not_enforced"; reason: "off" };
    }) => void;
    jest
      .mocked(transcribeSnippet)
      .mockImplementationOnce(async (_meeting, snapshot) => {
        expect(snapshot.pcmSpans).toEqual([
          {
            sourceId: "user:speaker",
            sequence: 0,
            startByte: 0,
            endByte: 61440,
          },
        ]);
        return new Promise((resolve) => {
          resolveFast = resolve;
        });
      })
      .mockResolvedValueOnce(
        status === "failed"
          ? { status: "failed", reason: "transcription_error" }
          : {
              status: "skipped",
              reason: "non_speech",
              coverage: {
                pcmSha256: "a".repeat(64),
                audioBytes: 138240,
                policyFingerprint: "saved-policy",
              },
            },
      );
    try {
      startRecordingContentCheckpoint(meeting);
      await meeting.recordingContentTask;
      await subscribeToUserVoice(meeting, "speaker");
      userStartTalking(meeting, "speaker");
      stream.write(Buffer.alloc(61440, 1));
      userStopTalking(meeting, "speaker");
      await jest.advanceTimersByTimeAsync(
        meeting.runtimeConfig!.transcription.fastSilenceMs,
      );
      stream.write(Buffer.alloc(76800, 2));
      resolveFast({
        status: "succeeded",
        text: "Saved immutable prefix",
        admission: { kind: "not_enforced", reason: "off" },
      });
      await jest.advanceTimersByTimeAsync(0);
      clearSnippetTimer(meeting, "speaker");
      startProcessingSnippet(meeting, "speaker");
      await jest.advanceTimersByTimeAsync(0);
      await meeting.audioData.audioFiles[0].processingPromise;
      checkpointCompletedTranscription(meeting);
      const saved = await readTestTranscript(artifacts);
      if (status === "failed")
        expect(saved.entries[0].correspondence).toEqual({
          kind: "pcm",
          spans: [
            {
              sourceId: "user:speaker",
              sequence: 0,
              startByte: 0,
              endByte: 61440,
            },
          ],
        });
      else {
        expect(saved.entries).toEqual([]);
        expect(saved.omitted).toEqual({
          kind: "pcm",
          spans: [
            {
              sourceId: "user:speaker",
              sequence: 0,
              startByte: 0,
              endByte: 138240,
            },
          ],
        });
        expect(
          meeting.audioData.audioFiles[0].finalSpeechRejection,
        ).toMatchObject({
          policyFingerprint: "saved-policy",
        });
      }
      await meeting.recordingCapture.finish();
      jest.useRealTimers();
      const f = await recoveryFixture("", {
        artifacts: pcm.filter((item) => item.kind === "audio"),
        transcript: (payload) => {
          payload.entries = saved.entries;
          payload.omitted = saved.omitted;
        },
        context: (context) => {
          if (context.settings.availability !== "available")
            throw new Error("settings");
          context.settings.value.transcription.finalPassEnabled = false;
          context.settings.value.premiumTranscription = {
            enabled: false,
            cleanupEnabled: false,
          };
          context.prompts.transcription = {
            availability: "available",
            value: {
              name: "original",
              version: 1,
              label: "original",
              type: "text",
              template: "Original",
            },
          };
        },
      });
      const { readRecoveryContent } =
        await import("../../src/services/meetingRecoveryContent");
      const content = await readRecoveryContent(
        f.claim.history,
        f.reader,
        meeting.ownershipSignal!,
      );
      const beforeRecoveryRequests = jest.mocked(transcribeContentSnippet).mock
        .calls.length;
      const result = await recoverTranscript(
        content,
        f.reader,
        meeting.ownershipSignal!,
        (run) => run(),
      );
      if (status === "failed") {
        expect(
          jest.mocked(transcribeContentSnippet).mock.calls.at(-1)![1].chunks[0],
        ).toEqual(Buffer.alloc(76800, 2));
        expect(result.text.match(/Saved immutable prefix/g)).toHaveLength(1);
        expect(result.segments).toHaveLength(2);
      } else {
        expect(result).toEqual({ text: "", segments: [] });
        expect(jest.mocked(transcribeContentSnippet).mock.calls).toHaveLength(
          beforeRecoveryRequests,
        );
      }
    } finally {
      clearSnippetTimer(meeting, "speaker");
      stopRecordingCapture(meeting);
      await waitForCaptureStreamSettlement(meeting);
      meeting.recordingCapture.fence();
      await meeting.recordingCapture.settled();
      meeting.recordingCapture.releaseSettledBuffers();
      rmSync(directory, { recursive: true, force: true });
      jest.useRealTimers();
    }
  },
);
test("actual compile freezes selected membership before asynchronous cleanup", async () => {
  const { meeting, artifacts } = await fixture();
  startRecordingContentCheckpoint(meeting);
  await meeting.recordingContentTask;
  Object.assign(meeting.guild.members, { cache: new Map() });
  const first = {
    userId: "speaker",
    timestamp: 2000,
    transcript: "Original input",
    transcriptCorrespondence: { kind: "text_only" as const },
    processing: false,
    audioOnlyProcessing: false,
  };
  meeting.audioData.audioFiles.push(first);
  Object.assign(meeting.runtimeConfig!.premiumTranscription, {
    enabled: true,
    cleanupEnabled: true,
  });
  let complete!: (text: string) => void;
  let executionEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    executionEntered = resolve;
  });
  jest.mocked(cleanupContentTranscription).mockImplementationOnce(() => {
    executionEntered();
    return new Promise((resolve) => {
      complete = resolve;
    });
  });
  guardRecordingFinalization(meeting);
  const compiled = compileTranscriptions(
    { users: { cache: new Map() } } as never,
    meeting,
  );
  await entered;
  meeting.audioData.audioFiles.push({
    userId: "speaker",
    timestamp: 3000,
    transcript: "Outside held cleanup",
    transcriptCorrespondence: { kind: "text_only" },
    processing: false,
    audioOnlyProcessing: false,
  });
  complete("Cleaned input");
  const finalText = await compiled;
  checkpointCompletedTranscription(meeting, {
    finalText,
    cleanup: "acknowledged",
  });
  expect(finalText).not.toContain("Outside held cleanup");
  expect((await readTestTranscript(artifacts)).processing).toMatchObject({
    finalText,
    correspondence: { kind: "text_only" },
    supplementalEntries: true,
  });
});
