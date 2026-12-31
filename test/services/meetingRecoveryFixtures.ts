import { createHash } from "node:crypto";
import {
  inMemoryCheckpointStore,
  inspectStored,
} from "../fixtures/checkpointStore";
import { createRecordingCheckpointService } from "../../src/services/recordingCheckpointService";
import { resolveMeetingRuntimeConfig } from "../../src/services/meetingConfigService";
import {
  generationContextSchema,
  completedTranscriptionSchema,
} from "../../src/types/recordingContent";
import { history } from "../fixtures/meetingHistory";
import type { MeetingHistory, ActiveMeetingLease } from "../../src/types/db";
import type {
  CheckpointArtifactInput,
  RecordingCaptureState,
} from "../../src/types/recordingCheckpoint";

/** The same PCM format and interval ownership for incoming and verified artifacts. */
export function pcmMetadata(
  sourceId: string,
  sequence: number,
  intervals: Array<{ startOffsetMs: number; durationMs: number }>,
) {
  return {
    kind: "audio" as const,
    sourceId,
    sequence,
    contentType: "audio/pcm",
    format: { encoding: "pcm_s16le" as const, sampleRate: 48000, channels: 2 },
    coverage: {
      kind: "known" as const,
      intervals: intervals.map((interval) => ({ sourceId, ...interval })),
    },
  };
}

export function pcmArtifact(
  sourceId: string,
  sequence: number,
  bytes: Buffer,
  intervals: Array<{ startOffsetMs: number; durationMs: number }>,
): CheckpointArtifactInput {
  return {
    ...pcmMetadata(sourceId, sequence, intervals),
    bytes,
    checksumSha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

export async function recoveryFixture(
  text = "We agreed to finish the release testing tomorrow.",
  options: {
    guildId?: string;
    nowMs?: number;
    timestamp?: string;
    requested?: { transcribeMeeting: boolean; generateNotes: boolean };
    /** The capture state the manifest records; still capturing by default. */
    captureState?: RecordingCaptureState;
    artifacts?: CheckpointArtifactInput[];
    context?: (
      context: ReturnType<typeof generationContextSchema.parse>,
    ) => void;
    transcriptDeltas?: (
      transcript: ReturnType<typeof completedTranscriptionSchema.parse>,
    ) => ReturnType<typeof completedTranscriptionSchema.parse>[];
    transcript?: (
      transcript: ReturnType<typeof completedTranscriptionSchema.parse>,
    ) => void;
  } = {},
) {
  const nowMs = options.nowMs ?? Date.now();
  const now = Math.floor(nowMs / 1000);
  const row: MeetingHistory = {
    ...history,
    ...(options.timestamp
      ? {
          timestamp: options.timestamp,
          channelId_timestamp: `${history.channelId}#${options.timestamp}`,
        }
      : {}),
    guildId: options.guildId ?? history.guildId,
    participants: [],
    textChannelId: "text",
    ...(options.requested ?? {}),
  };
  const histories = new Map([[row.guildId, [row]]]);
  const ownership = {
    guildId: row.guildId,
    meetingId: row.meetingId,
    ownerInstanceId: "old",
    executionVersion: 1,
    voiceOperationAttemptId: "original-voice",
    sessionMode: "meeting" as const,
  };
  const leases = new Map<string, ActiveMeetingLease>([
    [
      row.guildId,
      {
        ...ownership,
        voiceChannelId: row.channelId,
        textChannelId: "text",
        isAutoRecording: false,
        leaseExpiresAt: now + 60,
        createdAt: row.timestamp,
        updatedAt: row.timestamp,
        expiresAt: now + 120,
      },
    ],
  ]);
  const { repository, objects } = inMemoryCheckpointStore(histories, leases);
  const upload = jest.fn(async (key: string, body: string | Uint8Array) => {
    objects.set(key, Buffer.from(body));
    return key;
  });
  const read = jest.fn(async (key: string) => objects.get(key));
  const reader = createRecordingCheckpointService({
    repository,
    objects: { upload, read, inspect: inspectStored(objects) },
  });
  const capture = {
    guildId: row.guildId,
    channelId: row.channelId,
    channelId_timestamp: row.channelId_timestamp,
    meetingId: row.meetingId,
    ownerInstanceId: "old",
    executionVersion: 1,
    reservedAt: row.timestamp,
    captureStartedAt: row.timestamp,
    requested: options.requested ?? {
      transcribeMeeting: true,
      generateNotes: true,
    },
  };
  const runtimeConfig = await resolveMeetingRuntimeConfig({
    guildId: row.guildId,
    channelId: row.channelId,
    userId: "123",
  });
  const model = {
    model: "original-model",
    provider: "openai" as const,
    params: {},
  };
  const prompt = {
    availability: "available" as const,
    value: {
      type: "chat" as const,
      name: "original",
      label: "original",
      version: 12,
      template: [
        {
          role: "user" as const,
          content: "{{formattedContext}} {{transcript}} {{notes}}",
        },
      ],
    },
  };
  const payload = generationContextSchema.parse({
    schemaVersion: 1,
    kind: "generation_context",
    capture,
    capturedAt: row.timestamp,
    creatorId: "123",
    serverName: "Saved server",
    serverDescription: "Saved description",
    voiceChannelName: "Saved channel",
    events: "Saved events",
    channelNames: "Saved channels",
    botDisplayName: "Saved bot",
    botNames: ["Saved bot"],
    tags: [],
    participants: [{ id: "123", username: "Speaker" }],
    attendance: ["<@123>"],
    promptVisibleRoleIds: ["456"],
    mentionableRoles: [{ id: "456", name: "Role" }],
    chatContext: "",
    participantRoster: "<@123>",
    roleRoster: "<@&456>",
    attendees: "<@123>",
    settings: {
      availability: "available",
      value: {
        models: {
          notes: model,
          meetingSummary: model,
          transcription: model,
          transcriptionCleanup: model,
        },
        transcription: runtimeConfig.transcription,
        premiumTranscription: runtimeConfig.premiumTranscription,
        dictionary: runtimeConfig.dictionary,
        visionCaptions: runtimeConfig.visionCaptions,
        notes: {
          longStoryTestMode: false,
          longStoryTargetChars: 1,
          contextTestMode: false,
          enableMemory: false,
          memoryDepth: 0,
          maxContextLength: 1000,
        },
      },
    },
    context: {
      availability: "available",
      recentMeetings: [],
      formattedContext: "Original context",
      dictionaryEntries: [],
    },
    recentMeetingNames: { availability: "available", value: "Original names" },
    prompts: { notes: prompt, summary: prompt },
  });
  const transcript = completedTranscriptionSchema.parse({
    schemaVersion: 1,
    kind: "completed_transcription",
    capture,
    capturedAt: row.timestamp,
    entries: text
      ? [
          {
            sourceId: "user:123",
            userId: "123",
            source: "voice",
            timestamp: Date.parse(row.timestamp),
            text,
            speakerLabel: "Speaker",
            completedAt: row.timestamp,
            revision: 0,
          },
        ]
      : [],
  });
  function artifact(
    kind: "context" | "transcription" | "transcription_delta",
    value: unknown,
    sequence = 1,
  ): CheckpointArtifactInput {
    const bytes = Buffer.from(JSON.stringify(value));
    return {
      kind,
      sourceId: kind,
      sequence,
      contentType: "application/json",
      coverage: { kind: "unknown" },
      bytes,
      checksumSha256: createHash("sha256").update(bytes).digest("hex"),
    };
  }
  function transcriptDeltaArtifacts() {
    const deltas = options.transcriptDeltas?.(transcript) ?? [];
    return deltas.map((delta, i) =>
      artifact("transcription_delta", delta, i + 2),
    );
  }
  options.context?.(payload);
  options.transcript?.(transcript);
  const result = await reader.flush({
    signal: new AbortController().signal,
    ownership,
    capture,
    captureState: options.captureState ?? {
      kind: "capturing",
      startedAt: row.timestamp,
    },
    expectedStatus: "starting",
    previous: undefined,
    artifacts: [
      artifact("context", payload),
      artifact("transcription", transcript),
      ...transcriptDeltaArtifacts(),
      ...(options.artifacts ?? []),
    ],
  });
  if (result.kind !== "committed")
    throw new Error("Fixture checkpoint was not committed");
  leases.delete(row.guildId);
  // The finisher reads the row as the capture left it; nothing claims it first.
  const saved = await repository.getMeetingHistory(row);
  if (!saved) throw new Error("Fixture history row is missing");
  const claim = { history: saved };
  return {
    repository,
    reader,
    objects,
    upload,
    read,
    claim,
    payload,
    transcript,
    leases,
    now,
    nowMs,
    histories,
  };
}

// Each piece is longer than the live transcription minimum (0.3 s).
export const PIECE_MS = 400;
export const PIECE_BYTES = 192 * PIECE_MS;
export const SAVED_TEXT = "We agreed to finish the release testing tomorrow.";

export function pieces(count: number, sourceId = "user:123") {
  return Array.from({ length: count }, (_, sequence) =>
    pcmArtifact(sourceId, sequence, Buffer.alloc(PIECE_BYTES, sequence + 1), [
      { startOffsetMs: sequence * PIECE_MS, durationMs: PIECE_MS },
    ]),
  );
}

/** Saved entry for piece 1 of three; pieces 0 and 2 have no transcript yet. */
export function savedMiddlePiece(
  text = SAVED_TEXT,
  captureState?: RecordingCaptureState,
) {
  return recoveryFixture(text, {
    captureState,
    artifacts: pieces(3),
    transcript: (saved) => {
      saved.entries[0].correspondence = {
        kind: "pcm",
        spans: [
          {
            sourceId: "user:123",
            sequence: 1,
            startByte: 0,
            endByte: PIECE_BYTES,
          },
        ],
      };
    },
  });
}
