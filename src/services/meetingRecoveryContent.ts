import {
  createPcmBudget,
  PCM_RESERVED_COPIES,
} from "./recordingCheckpointCapture";
import { setTimeout } from "node:timers/promises";
import { LIFECYCLE } from "./lifecycleTiming";
import {
  BYTES_PER_SAMPLE,
  MINIMUM_TRANSCRIPTION_LENGTH,
  PROCESSING_RETRY_MAX_CONCURRENT,
  RECORD_SAMPLE_RATE,
} from "../constants";
import { processRecoveryTranscript } from "./recoveryTranscriptionProcessing";
import {
  createRecoveryArtifactScope,
  type RecoveryArtifactScope,
} from "./recoveryArtifactScope";
import type { TranscriptSegment } from "../types/transcript";
import { hasMaterialAudioLoss } from "../utils/captureIncomplete";
import { resolveAudioFileText } from "../utils/audioTranscript";
import type { AudioFileData } from "../types/audio";
import { isDeepStrictEqual } from "node:util";
import type { MeetingHistory } from "../types/db";
import type { MeetingNotesInput } from "../types/meeting-data";
import {
  generationContextSchema,
  type GenerationContextCheckpoint,
  type SavedRecordingSettings,
} from "../types/recordingContent";
import { readCheckpointTranscription } from "./checkpointTranscriptionReader";
import { recordingCheckpointSchema } from "../types/recordingCheckpoint";
import type {
  CheckpointArtifact,
  RecordingCheckpoint,
} from "../types/recordingCheckpoint";
import { createRecordingCheckpointService } from "./recordingCheckpointService";
import { compileSavedChatPrompt } from "./savedRecordingPrompt";
import { getTranscriptionTextQuality } from "../utils/transcriptionText";
import { buildDictionaryPromptLines } from "../utils/dictionary";
import {
  MODEL_SELECTION_DEFAULTS,
  RETIRED_TRANSCRIPTION_MODELS,
  isRetiredModel,
} from "../config/modelChoices";
import { resolveChatParamsForRole } from "./openaiModelParams";
import { chatContextVariables } from "./notesPromptService";
import {
  transcribeContentSnippet,
  type TranscriptionContentInput,
} from "./transcriptionService";

export type RecoveryReader = Pick<
  ReturnType<typeof createRecordingCheckpointService>,
  "read" | "readVerifiedObject"
>;
export class InvalidRecoveryContent extends Error {}
export class TranscriptOverlapUnknown extends Error {}
import {
  transcriptCorrespondenceSchema,
  type PcmSpan,
  type TranscriptCorrespondence,
} from "../types/transcriptCorrespondence";
import { normalizePcmSpans } from "../utils/transcriptCorrespondence";
function latest(
  artifacts: CheckpointArtifact[],
  kind: CheckpointArtifact["kind"],
) {
  return artifacts
    .filter((item) => item.kind === kind)
    .sort((a, b) => b.sequence - a.sequence)[0];
}
function boundContent(
  capture: RecordingCheckpoint["capture"],
  actual: RecordingCheckpoint["capture"],
) {
  if (!isDeepStrictEqual(capture, actual))
    throw new InvalidRecoveryContent(
      "Saved content capture differs from manifest",
    );
}
export async function readRecoveryContent(
  history: MeetingHistory,
  reader: RecoveryReader,
  signal: AbortSignal,
) {
  const pointer = history.checkpoint
    ? recordingCheckpointSchema.parse(history.checkpoint)
    : undefined;
  if (
    !pointer ||
    pointer.capture.meetingId !== history.meetingId ||
    pointer.capture.guildId !== history.guildId ||
    pointer.capture.channelId_timestamp !== history.channelId_timestamp ||
    pointer.capture.channelId !== history.channelId
  )
    throw new InvalidRecoveryContent("No bound committed checkpoint");
  if (!(await reader.readVerifiedObject(pointer.manifest, signal)))
    throw new InvalidRecoveryContent(
      "Committed manifest is missing or corrupt",
    );
  const verified = await reader.read(pointer, signal);
  const contextRef = latest(verified.manifest.artifacts, "context");
  if (!contextRef)
    throw new InvalidRecoveryContent("Verified original context unavailable");
  const contextBytes = await reader.readVerifiedObject(
    contextRef.object,
    signal,
  );
  if (!contextBytes)
    throw new InvalidRecoveryContent("Context verification changed");
  const context = generationContextSchema.parse(
    JSON.parse(Buffer.from(contextBytes).toString("utf8")),
  );
  boundContent(pointer.capture, context.capture);
  const verifiedKeys = new Set(
    verified.verified.map(({ object }) => object.key),
  );
  const transcript = await readCheckpointTranscription(
    verified.manifest.artifacts,
    pointer.capture,
    async (object) => {
      if (!verifiedKeys.has(object.key)) return undefined;
      const bytes = await reader.readVerifiedObject(object, signal);
      if (!bytes)
        throw new InvalidRecoveryContent("Transcription verification changed");
      return bytes;
    },
  );
  signal.throwIfAborted();
  return {
    ...verified,
    context,
    audioLoss: recoverAudioLoss(history.audioLoss, context, verified.missing),
    entries: transcript?.entries,
    processing: transcript?.processing,
    omitted: transcript?.omitted,
  };
}
export type RecoveryContent = Awaited<ReturnType<typeof readRecoveryContent>>;
function recoverAudioLoss(
  captureLoss: MeetingHistory["audioLoss"],
  context: Pick<GenerationContextCheckpoint, "captureIncomplete">,
  missing: CheckpointArtifact[],
): MeetingHistory["audioLoss"] {
  const daveUpperBoundMs = captureLoss?.daveUpperBoundMs;
  const unmeasuredCaptureLoss =
    captureLoss?.unmeasuredCaptureLoss ||
    (context.captureIncomplete && !hasMaterialAudioLoss({ daveUpperBoundMs }));
  let missingCheckpointAudioMs = 0;
  let missingOtherCheckpointArtifacts = 0;
  for (const item of missing) {
    if (item.kind !== "audio") {
      missingOtherCheckpointArtifacts++;
      continue;
    }
    const bytesPerSecond =
      item.format.sampleRate * item.format.channels * BYTES_PER_SAMPLE;
    missingCheckpointAudioMs += Math.ceil(
      (item.object.byteLength * 1000) / bytesPerSecond,
    );
  }
  if (!daveUpperBoundMs && !unmeasuredCaptureLoss && !missing.length)
    return undefined;
  return {
    daveUpperBoundMs,
    missingCheckpointAudioMs: missingCheckpointAudioMs || undefined,
    unmeasuredCaptureLoss: unmeasuredCaptureLoss ? true : undefined,
    missingOtherCheckpointArtifacts:
      missingOtherCheckpointArtifacts || undefined,
  };
}

export const INTERRUPTED_CAPTURE_NOTICE =
  "This recording ended abruptly. The interruption cause is unknown.";
const NO_INVENTED_DISCUSSION =
  "Saved content can contain gaps. Describe only confirmed conversation; never invent missing discussion, decisions, or an ending.";
/** A completed capture whose saved content is still partial: gaps, but no interruption. */
export const SAVED_CONTENT_GAP_NOTICE = `Some of this recording's saved audio could not be used. ${NO_INVENTED_DISCUSSION}`;
export function recoveryCaptureNotice(
  content: RecoveryContent,
  interrupted: boolean,
) {
  const timing = content.verified.some(
    (item) =>
      item.kind === "audio" &&
      (!item.timing || item.timing.maxCursorAdjustmentMs > 0),
  );
  return [
    interrupted
      ? INTERRUPTED_CAPTURE_NOTICE
      : "These notes were recovered after processing stopped.",
    NO_INVENTED_DISCUSSION,
    content.missing.length
      ? `${content.missing.length} checkpoint artifacts could not be verified.`
      : "Only verified saved content is included.",
    content.context.captureIncomplete
      ? "The original receiver recorded capture gaps."
      : "",
    timing
      ? "Audio timing uses sample positions and observed gaps; exact physical wall-clock alignment is uncertain."
      : "Do not infer conversation outside the saved intervals.",
  ].join(" ");
}
type FrozenTextRole =
  "notes" | "meetingSummary" | "transcriptionCleanup" | "imageCaption";
type FrozenTextModel = SavedRecordingSettings["models"]["notes"];
// The saved settings keep the frozen model; a retired one runs on the default.
export function currentFrozenModel(
  role: FrozenTextRole,
  frozen: FrozenTextModel,
  meetingId: string,
): FrozenTextModel {
  if (!isRetiredModel(role, frozen.model)) return frozen;
  const model = MODEL_SELECTION_DEFAULTS[role];
  console.warn("Recovery text model superseded.", {
    meetingId,
    role,
    frozenModel: frozen.model,
    model,
  });
  return {
    ...frozen,
    model,
    params: resolveChatParamsForRole({ role, model }),
  };
}
export function transcriptionInput(
  context: GenerationContextCheckpoint,
  signal: AbortSignal,
  effect: TranscriptionContentInput["effect"],
  artifacts?: RecoveryArtifactScope,
): TranscriptionContentInput {
  if (
    context.settings.availability !== "available" ||
    context.context.availability !== "available"
  )
    throw new InvalidRecoveryContent(
      "Original transcription inputs unavailable",
    );
  const settings = context.settings.value;
  const frozenModel = settings.models.transcription.model;
  // The saved settings keep the frozen model.
  const superseded = RETIRED_TRANSCRIPTION_MODELS.includes(frozenModel);
  if (superseded)
    console.warn("Recovery transcription model superseded.", {
      meetingId: context.capture.meetingId,
      frozenModel,
      model: MODEL_SELECTION_DEFAULTS.transcription,
    });
  return {
    tempDirectory: artifacts?.directory,
    meetingId: context.capture.meetingId,
    creator: { id: context.creatorId },
    guild: { id: context.capture.guildId },
    voiceChannel: { id: context.capture.channelId },
    signal,
    effect,
    keywords: buildDictionaryPromptLines(
      context.context.dictionaryEntries,
      settings.dictionary,
    ).transcriptionKeywords,
    runtimeConfig: {
      transcription: settings.transcription,
      modelChoices: {
        transcription: superseded
          ? MODEL_SELECTION_DEFAULTS.transcription
          : frozenModel,
      },
    },
  };
}
const RECOVERY_CHUNK_FRAMES = 48000 * 30;
const PCM_FRAME_BYTES = 4;
// Each load holds one group at a time; the finisher and the processing retry
// worker each run at most their own cap of loads on one worker.
const RECOVERY_CONCURRENT_LOADS =
  LIFECYCLE.maxConcurrentFinishes + PROCESSING_RETRY_MAX_CONCURRENT;
/**
 * Loading saved audio has its own allowance, apart from live capture, so a
 * load can never refuse a live recording and a busy capture never fails a load.
 */
export const recoveryPcmBudget = createPcmBudget(
  RECOVERY_CONCURRENT_LOADS *
    RECOVERY_CHUNK_FRAMES *
    PCM_FRAME_BYTES *
    PCM_RESERVED_COPIES,
);
type RecoveryAudioSlice = {
  artifact: Extract<CheckpointArtifact, { kind: "audio" }>;
  startFrame: number;
  frames: number;
  byteOffset: number;
};
type RecoveryAudioGroup = {
  sourceId: string;
  startFrame: number;
  endFrame: number;
  slices: RecoveryAudioSlice[];
};
function alignedFrame(milliseconds: number) {
  const frames = milliseconds * 48;
  const rounded = Math.round(frames);
  if (
    !Number.isSafeInteger(rounded) ||
    rounded < 0 ||
    Math.abs(frames - rounded) > 0.000001
  )
    throw new InvalidRecoveryContent("PCM coverage is not frame aligned");
  return rounded;
}
type ByteRange = { startByte: number; endByte: number };
function audioGroups(
  item: Extract<CheckpointArtifact, { kind: "audio" }>,
  byteLength: number,
  residual: readonly ByteRange[],
) {
  if (item.coverage.kind !== "known")
    throw new InvalidRecoveryContent("PCM coverage unavailable");
  const intervals: Array<{
    startFrame: number;
    startByte: number;
    endByte: number;
  }> = [];
  let offset = 0;
  let lastEnd = 0;
  for (const interval of item.coverage.intervals) {
    const startFrame = alignedFrame(interval.startOffsetMs);
    const frames = alignedFrame(interval.durationMs);
    if (interval.sourceId !== item.sourceId || !frames || startFrame < lastEnd)
      throw new InvalidRecoveryContent(
        "PCM interval coverage is invalid or overlapping",
      );
    intervals.push({
      startFrame,
      startByte: offset,
      endByte: offset + frames * 4,
    });
    offset += frames * 4;
    lastEnd = startFrame + frames;
  }
  if (offset !== byteLength)
    throw new InvalidRecoveryContent(
      "PCM interval coverage differs from saved bytes",
    );
  const groups: RecoveryAudioGroup[] = [];
  for (const range of residual) {
    // An excluded represented range is a hard split, never padded back into ASR.
    let group: RecoveryAudioGroup | undefined;
    for (const interval of intervals) {
      let byteOffset = Math.max(range.startByte, interval.startByte);
      const endByte = Math.min(range.endByte, interval.endByte);
      let startFrame =
        interval.startFrame + (byteOffset - interval.startByte) / 4;
      while (byteOffset < endByte) {
        if (!group || startFrame >= group.startFrame + RECOVERY_CHUNK_FRAMES) {
          group = {
            sourceId: item.sourceId,
            startFrame,
            endFrame: startFrame,
            slices: [],
          };
          groups.push(group);
        }
        const frames = Math.min(
          (endByte - byteOffset) / 4,
          group.startFrame + RECOVERY_CHUNK_FRAMES - startFrame,
        );
        group.slices.push({ artifact: item, startFrame, frames, byteOffset });
        group.endFrame = startFrame + frames;
        byteOffset += frames * 4;
        startFrame += frames;
      }
    }
  }
  return groups;
}
function correspondenceSpans(
  value: TranscriptCorrespondence | undefined,
  content: RecoveryContent,
  sourceId?: string,
): PcmSpan[] {
  if (!value) return [];
  const parsed = transcriptCorrespondenceSchema.parse(value);
  if (parsed.kind === "text_only") return [];
  for (const span of parsed.spans) {
    if (sourceId && sourceId !== span.sourceId)
      throw new InvalidRecoveryContent(
        "Transcript receipt source differs from entry",
      );
    const pieces = content.manifest.artifacts.filter(
      (item) =>
        item.kind === "audio" &&
        item.sourceId === span.sourceId &&
        item.sequence === span.sequence,
    );
    if (pieces.length > 1)
      throw new InvalidRecoveryContent("Ambiguous PCM piece identity");
    // An open or unverified piece proves no coverage of a different saved piece.
    if (pieces[0] && span.endByte > pieces[0].object.byteLength)
      throw new InvalidRecoveryContent(
        "Transcript receipt exceeds saved PCM bytes",
      );
  }
  return parsed.spans;
}
function residualRanges(
  item: Extract<CheckpointArtifact, { kind: "audio" }>,
  spans: readonly PcmSpan[],
): ByteRange[] {
  const ranges: ByteRange[] = [];
  let cursor = 0;
  for (const span of normalizePcmSpans(
    spans.filter(
      (span) =>
        span.sourceId === item.sourceId && span.sequence === item.sequence,
    ),
  )) {
    if (span.endByte > item.object.byteLength)
      throw new InvalidRecoveryContent(
        "Transcript receipt exceeds saved PCM bytes",
      );
    if (cursor < span.startByte)
      ranges.push({ startByte: cursor, endByte: span.startByte });
    cursor = span.endByte;
  }
  if (cursor < item.object.byteLength)
    ranges.push({ startByte: cursor, endByte: item.object.byteLength });
  return ranges;
}
/**
 * Live capture never sent a turn at or under its saved minimum, and the
 * provider rejects a sliver as corrupt on every attempt. A residual range is
 * often a fragment of a longer turn, so a raised minimum never drops more than
 * the sliver the constant names.
 */
function isUnderRecoveryFloor(
  group: RecoveryAudioGroup,
  input: TranscriptionContentInput,
) {
  const minimumSeconds = Math.min(
    input.runtimeConfig?.transcription.minSnippetSeconds ??
      MINIMUM_TRANSCRIPTION_LENGTH,
    MINIMUM_TRANSCRIPTION_LENGTH,
  );
  return (
    (group.endFrame - group.startFrame) / RECORD_SAMPLE_RATE <= minimumSeconds
  );
}
// A queue refusal never reached the provider, so it is retried within the
// attempt; the waits bound one piece to 20 s before the attempt fails.
export const RECOVERY_QUEUE_RETRIES = 4;
export const RECOVERY_QUEUE_RETRY_DELAY_MS = 5_000;
async function transcribeRecoveryPiece(
  input: TranscriptionContentInput,
  snippet: Parameters<typeof transcribeContentSnippet>[1],
) {
  for (let retry = 0; ; retry += 1) {
    const result = await transcribeContentSnippet(input, snippet, {
      tempSuffix: "recovery",
    });
    if (
      result.status !== "failed" ||
      result.reason !== "queue_rejected" ||
      retry === RECOVERY_QUEUE_RETRIES
    )
      return result;
    await setTimeout(RECOVERY_QUEUE_RETRY_DELAY_MS, undefined, {
      signal: input.signal,
    });
  }
}
async function transcribeAudioGroup(
  group: RecoveryAudioGroup,
  readAudio: (object: CheckpointArtifact["object"]) => Promise<Uint8Array>,
  input: TranscriptionContentInput,
  userId: string,
  timestamp: number,
) {
  input.signal.throwIfAborted();
  if (isUnderRecoveryFloor(group, input)) return "";
  const length = (group.endFrame - group.startFrame) * PCM_FRAME_BYTES;
  if (!recoveryPcmBudget.reserve(length))
    throw new Error("Recovery PCM budget unavailable");
  try {
    // Silence is temporary alignment scratch, never newly claimed capture coverage.
    const buffer = Buffer.alloc(length);
    for (const slice of group.slices) {
      const bytes = await readAudio(slice.artifact.object);
      buffer.set(
        bytes.subarray(slice.byteOffset, slice.byteOffset + slice.frames * 4),
        (slice.startFrame - group.startFrame) * 4,
      );
    }
    const result = await transcribeRecoveryPiece(input, {
      userId,
      timestamp,
      chunks: [buffer],
    });
    input.signal.throwIfAborted();
    if (result.status === "succeeded") return result.text;
    // Audio the speech gate rejects is empty text, never a failed attempt.
    if (result.status === "skipped") return "";
    throw new Error("Recovery transcription failed");
  } finally {
    // Awaited conversion/provider lifetime has settled, including cancellation/error.
    recoveryPcmBudget.release(length);
  }
}
async function recoverAudioIntervals(
  residual: Array<{
    item: Extract<CheckpointArtifact, { kind: "audio" }>;
    ranges: ByteRange[];
  }>,
  reader: RecoveryReader,
  input: TranscriptionContentInput,
  startedAt: number,
): Promise<AudioFileData[]> {
  const signal = input.signal;
  signal.throwIfAborted();
  const groups = residual.flatMap(({ item, ranges }) => {
    if (
      item.format.sampleRate !== 48000 ||
      item.format.channels !== 2 ||
      item.object.byteLength > 64 * 1024 * 1024 ||
      item.coverage.kind !== "known"
    )
      throw new InvalidRecoveryContent(
        "Unsupported or unaligned PCM checkpoint",
      );
    return audioGroups(item, item.object.byteLength, ranges);
  });
  groups.sort(
    (a, b) =>
      a.sourceId.localeCompare(b.sourceId) || a.startFrame - b.startFrame,
  );
  const batches: RecoveryAudioGroup[] = [];
  for (const group of groups) {
    const previous = batches[batches.length - 1];
    // Only exact adjacency joins artifacts; gaps and represented ranges stay split.
    if (
      previous?.sourceId === group.sourceId &&
      previous.endFrame === group.startFrame &&
      group.endFrame - previous.startFrame <= RECOVERY_CHUNK_FRAMES
    ) {
      previous.endFrame = group.endFrame;
      previous.slices.push(...group.slices);
    } else batches.push(group);
  }
  const files: AudioFileData[] = [];
  let loaded:
    { object: CheckpointArtifact["object"]; bytes: Uint8Array } | undefined;
  const readAudio = async (object: CheckpointArtifact["object"]) => {
    signal.throwIfAborted();
    if (loaded?.object !== object) {
      loaded = undefined;
      const bytes = await reader.readVerifiedObject(object, signal);
      if (!bytes)
        throw new InvalidRecoveryContent("Audio verification changed");
      loaded = { object, bytes };
    }
    return loaded.bytes;
  };
  for (const group of batches) {
    const userId = group.sourceId.split(":").slice(1).join(":");
    if (!/^[a-zA-Z0-9_-]+$/.test(userId))
      throw new InvalidRecoveryContent("Invalid saved source identity");
    const timestamp = startedAt + group.startFrame / 48;
    const text = await transcribeAudioGroup(
      group,
      readAudio,
      input,
      userId,
      timestamp,
    );
    if (!getTranscriptionTextQuality(text).trivial)
      files.push({
        userId,
        timestamp,
        transcript: text,
        transcriptCorrespondence: {
          kind: "pcm",
          spans: normalizePcmSpans(
            group.slices.map((slice) => ({
              sourceId: slice.artifact.sourceId,
              sequence: slice.artifact.sequence,
              startByte: slice.byteOffset,
              endByte: slice.byteOffset + slice.frames * 4,
            })),
          ),
        },
        source: group.sourceId.startsWith("bot:") ? "bot" : "voice",
        processing: false,
        audioOnlyProcessing: false,
      });
  }
  return files;
}
/** Validate every selected/omitted input before deciding whether recovery may dispatch. */
function validateTranscriptDispositions(
  content: RecoveryContent,
  entries: NonNullable<RecoveryContent["entries"]>,
) {
  const represented = entries.flatMap((entry) =>
    correspondenceSpans(entry.correspondence, content, entry.sourceId),
  );
  const omitted = correspondenceSpans(content.omitted, content);
  const aggregate = correspondenceSpans(
    content.processing?.correspondence,
    content,
  );
  const dispositions = [...represented, ...omitted].sort(
    (a, b) =>
      a.sourceId.localeCompare(b.sourceId) ||
      a.sequence - b.sequence ||
      a.startByte - b.startByte,
  );
  for (let i = 1; i < dispositions.length; i++) {
    const before = dispositions[i - 1],
      after = dispositions[i];
    if (
      before.sourceId === after.sourceId &&
      before.sequence === after.sequence &&
      before.endByte > after.startByte
    )
      throw new InvalidRecoveryContent("Transcript input dispositions overlap");
  }
  return { represented, dispositions, aggregate };
}
function speechRangesFor(content: RecoveryContent) {
  const captureStart = Date.parse(
    content.manifest.capture.captureStartedAt ?? "",
  );
  const tracks = new Map(
    content.verified
      .filter((item) => item.kind === "audio")
      .map((audio) => [`${audio.sourceId}/${audio.sequence}`, audio]),
  );
  return (correspondence: AudioFileData["transcriptCorrespondence"]) => {
    if (correspondence?.kind !== "pcm" || !Number.isFinite(captureStart))
      return [];
    return correspondence.spans.flatMap((span) => {
      const track = tracks.get(`${span.sourceId}/${span.sequence}`);
      if (
        track?.coverage.kind !== "known" ||
        track.format.sampleRate !== 48_000 ||
        track.format.channels !== 2
      )
        return [];
      try {
        return audioGroups(track, track.object.byteLength, [span]).flatMap(
          ({ slices }) =>
            slices.map(({ startFrame, frames }) => ({
              start: captureStart + startFrame / 48,
              end: captureStart + (startFrame + frames) / 48,
            })),
        );
      } catch (error) {
        if (error instanceof InvalidRecoveryContent) return [];
        throw error;
      }
    });
  };
}

export async function recoverTranscript(
  content: RecoveryContent,
  reader: RecoveryReader,
  signal: AbortSignal,
  effect: TranscriptionContentInput["effect"],
): Promise<{ text: string; segments: TranscriptSegment[] }> {
  const audio = content.verified.filter((item) => item.kind === "audio");
  const acknowledgedText = content.processing?.finalText;
  const entries = content.entries ?? [];
  const { dispositions, aggregate } = validateTranscriptDispositions(
    content,
    entries,
  );
  if (acknowledgedText !== undefined) {
    if (
      content.processing?.supplementalEntries ||
      (audio.length && !content.processing?.correspondence) ||
      audio.some((item) => residualRanges(item, aggregate).length)
    )
      throw new TranscriptOverlapUnknown(
        "Acknowledged transcript overlap with uncovered input is unknown",
      );
    const resolveRanges = speechRangesFor(content);
    const segments = entries.map((entry) => {
      const speechRangesMs = resolveRanges(entry.correspondence);
      return {
        ...entry,
        startedAt: new Date(entry.timestamp).toISOString(),
        ...(speechRangesMs.length ? { speechRangesMs } : {}),
      };
    });
    return { text: acknowledgedText, segments };
  }
  const { text, segments } = await composeRecoveredTranscript(
    content,
    reader,
    signal,
    effect,
    dispositions,
  );
  return { text, segments };
}
/**
 * Re-transcribes every saved PCM range no saved entry represents (omitted and
 * never-transcribed audio) and keeps saved entries exactly as stored.
 */
export async function retranscribeOmittedRanges(
  content: RecoveryContent,
  reader: RecoveryReader,
  signal: AbortSignal,
  effect: TranscriptionContentInput["effect"],
): Promise<{
  text: string;
  segments: TranscriptSegment[];
  retranscribedRanges: number;
}> {
  const { represented } = validateTranscriptDispositions(
    content,
    content.entries ?? [],
  );
  return composeRecoveredTranscript(
    content,
    reader,
    signal,
    effect,
    represented,
  );
}
async function composeRecoveredTranscript(
  content: RecoveryContent,
  reader: RecoveryReader,
  signal: AbortSignal,
  effect: TranscriptionContentInput["effect"],
  covered: readonly PcmSpan[],
) {
  const artifacts = content.verified.some((item) => item.kind === "audio")
    ? await createRecoveryArtifactScope(content.manifest.capture.meetingId)
    : undefined;
  try {
    return await composeOwnedRecoveredTranscript(
      content,
      reader,
      signal,
      effect,
      covered,
      artifacts,
    );
  } finally {
    await artifacts?.close();
  }
}

async function composeOwnedRecoveredTranscript(
  content: RecoveryContent,
  reader: RecoveryReader,
  signal: AbortSignal,
  effect: TranscriptionContentInput["effect"],
  covered: readonly PcmSpan[],
  artifacts?: RecoveryArtifactScope,
) {
  const audio = content.verified.filter((item) => item.kind === "audio");
  const entries = content.entries ?? [];
  if (
    entries.some(
      (entry) =>
        !entry.correspondence &&
        audio.some((item) => item.sourceId === entry.sourceId),
    )
  )
    throw new TranscriptOverlapUnknown(
      "Legacy transcript overlap with saved PCM is unknown",
    );
  const files: AudioFileData[] = entries.map((entry) => ({
    userId: entry.userId,
    timestamp: entry.timestamp,
    transcript: entry.text,
    transcriptCorrespondence: entry.correspondence,
    source: entry.source,
    processing: false,
    audioOnlyProcessing: false,
  }));
  const residual = audio
    .map((item) => ({ item, ranges: residualRanges(item, covered) }))
    .filter(({ ranges }) => ranges.length);
  const savedCount = files.length;
  if (residual.length) {
    const input = transcriptionInput(
      content.context,
      signal,
      effect,
      artifacts,
    );
    const startedAt = Date.parse(
      content.manifest.capture.captureStartedAt ?? "",
    );
    if (!Number.isFinite(startedAt))
      throw new InvalidRecoveryContent("Original capture timing unavailable");
    files.push(
      ...(await recoverAudioIntervals(residual, reader, input, startedAt)),
    );
  }
  // Only ranges that came back with text count, so audio the gate rejects
  // again is "nothing to retry" rather than a recovered transcript.
  const retranscribedRanges = files.length - savedCount;
  const text = await processRecoveryTranscript(content, files, signal);
  const resolveRanges = speechRangesFor(content);
  // Cleanup can alter aggregate text, but cannot invent a more precise
  // speaker/time alignment for a segment.
  const segments = files.map((file): TranscriptSegment => {
    const participant = content.context.participants.find(
      (p) => p.id === file.userId,
    );
    const speechRangesMs = resolveRanges(file.transcriptCorrespondence);
    return {
      userId: file.userId,
      username: participant?.username,
      displayName: participant?.displayName,
      serverNickname: participant?.serverNickname,
      startedAt: new Date(file.timestamp).toISOString(),
      ...(speechRangesMs?.length ? { speechRangesMs } : {}),
      text: resolveAudioFileText(file),
      source: file.source,
    };
  });
  return {
    text,
    segments: [...segments].sort(
      (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt),
    ),
    retranscribedRanges,
  };
}
/** Saved content is partial when the capture or any of its pieces is incomplete. */
export function recoveredTranscriptionOutcome(
  content: RecoveryContent,
  interrupted: boolean,
): "partial" | "ready" {
  return interrupted ||
    content.context.captureIncomplete ||
    hasMaterialAudioLoss(content.audioLoss)
    ? "partial"
    : "ready";
}
/**
 * Generation from saved content for a capture that is not being recovered as
 * such: it is named like a live run. An interrupted capture keeps the recovery
 * notice; a completed one keeps only a gap notice, when its content is partial.
 */
export function liveShapedNotesInput<
  Input extends Pick<MeetingNotesInput, "captureNotice" | "processing">,
>(
  input: Input,
  history: Pick<MeetingHistory, "meetingName">,
  interrupted: boolean,
): Input & Pick<MeetingNotesInput, "meetingName" | "recovered"> {
  return {
    ...input,
    meetingName: history.meetingName,
    recovered: undefined,
    captureNotice: interrupted
      ? input.captureNotice
      : completedCaptureNotice(input),
  };
}
function completedCaptureNotice(
  input: Pick<MeetingNotesInput, "processing">,
): string | undefined {
  return input.processing?.transcription === "partial"
    ? SAVED_CONTENT_GAP_NOTICE
    : undefined;
}
export function recoveryNotesInput(
  history: MeetingHistory,
  content: RecoveryContent,
  transcript: string,
  signal: AbortSignal,
  interrupted: boolean,
): MeetingNotesInput {
  const context = content.context;
  if (
    context.settings.availability !== "available" ||
    context.context.availability !== "available" ||
    context.prompts.notes?.availability !== "available" ||
    context.prompts.summary?.availability !== "available" ||
    context.recentMeetingNames.availability !== "available"
  )
    throw new InvalidRecoveryContent("Original generation inputs unavailable");
  const settings = context.settings.value;
  const variables = {
    formattedContext: context.context.formattedContext,
    botDisplayName: context.botDisplayName,
    ...chatContextVariables(context.chatContext),
    participantRoster: context.participantRoster,
    serverName: context.serverName,
    serverDescription: context.serverDescription,
    voiceChannelName: context.voiceChannelName,
    attendees: context.attendees,
    roles: context.roleRoster,
    events: context.events,
    channelNames: context.channelNames,
    longStoryTargetChars: settings.notes.longStoryTargetChars,
    transcript,
  };
  return {
    meetingId: history.meetingId,
    guildId: history.guildId,
    channelId: history.channelId,
    ...context.capture.requested,
    startTime: new Date(context.capture.reservedAt),
    creator: { id: context.creatorId },
    guild: {
      id: history.guildId,
      name: context.serverName,
      description: context.serverDescription,
    },
    voiceChannel: { id: history.channelId, name: context.voiceChannelName },
    participants: new Map(context.participants.map((p) => [p.id, p])),
    attendance: new Set(context.attendance),
    tags: context.tags,
    meetingContext: history.context,
    finalTranscript: transcript,
    notesText:
      history.processing?.notes === "generated" ? history.notes : undefined,
    summarySentence:
      history.processing?.summary === "generated"
        ? history.summarySentence
        : undefined,
    summaryLabel:
      history.processing?.summary === "generated"
        ? history.summaryLabel
        : undefined,
    processing: {
      transcription: recoveredTranscriptionOutcome(content, interrupted),
      ...(history.processing?.notes === "generated"
        ? { notes: "generated" as const }
        : {}),
      ...(history.processing?.summary === "generated"
        ? { summary: "generated" as const }
        : {}),
    },
    signal,
    recovered: true,
    memoryDisabledAtCapture: !settings.notes.enableMemory,
    captureNotice: recoveryCaptureNotice(content, interrupted),
    notesPrompt: {
      ...compileSavedChatPrompt(context.prompts.notes.value, variables),
      promptVisibleRoleIds: context.promptVisibleRoleIds,
    },
    savedSummary: {
      prompt: context.prompts.summary.value,
      recentMeetingNames: context.recentMeetingNames.value,
    },
    frozenModels: {
      notes: currentFrozenModel(
        "notes",
        settings.models.notes,
        context.capture.meetingId,
      ),
      meetingSummary: currentFrozenModel(
        "meetingSummary",
        settings.models.meetingSummary,
        context.capture.meetingId,
      ),
    },
  };
}
