import { promises as fs } from "node:fs";
import path from "node:path";
import ffmpeg from "fluent-ffmpeg";
import { z } from "zod";
import {
  quoteFfmpegConcatPath,
  runFfmpegCommand,
} from "../audio/ffmpegLifecycle";
import type {
  PersonalMediaClaim,
  PersonalMediaUploadJobRecord,
  PersonalRecordingSegmentRecord,
  PersonalRecordingSourceRecord,
} from "../types/db";
import type { TranscriptSegment } from "../types/transcript";
import {
  buildSpeakerTurns,
  DEEPGRAM_MODEL,
  DeepgramRequestError,
  type DiarizedWord,
  isDesktopDiarizationEnabled,
  mapOffsetToWallClock,
  MILLIS_PER_SECOND,
  requestDiarization,
} from "./deepgramDiarizationService";
import { markPersonalRecordingUploadSegmentProcessed } from "./personalMediaUploadService";
import { fetchJsonFromS3, uploadObjectToS3 } from "./storageService";

const CHECKPOINT_VERSION = 1;

const diarizationCheckpointSchema = z.object({
  version: z.literal(CHECKPOINT_VERSION),
  provider: z.literal("deepgram"),
  model: z.literal(DEEPGRAM_MODEL),
  requestId: z.string(),
  audioSeconds: z.number(),
  diarizerArch: z.string().optional(),
  turns: z.array(
    z.object({
      speakerIndex: z.number(),
      startedAt: z.string(),
      text: z.string(),
    }),
  ),
});

export type DiarizationCheckpoint = z.infer<typeof diarizationCheckpointSchema>;

export const buildDiarizationCheckpointKey = (
  job: PersonalMediaUploadJobRecord,
  sourceId: string,
) => `personal/${job.ownerUserId}/${job.uploadId}/diarization/${sourceId}.json`;

const diarizedSpeakerIdPrefix = (job: PersonalMediaUploadJobRecord) =>
  `system:${job.uploadId}:speaker-`;

export const isDiarizedSpeakerId = (
  job: PersonalMediaUploadJobRecord,
  userId: string,
) => userId.startsWith(diarizedSpeakerIdPrefix(job));

type NormalizedSegment = {
  audioPath: string;
  sourcePath: string;
  durationSeconds: number;
};

export type DiarizedSourceDeps = {
  downloadAndNormalize(
    segment: PersonalRecordingSegmentRecord,
    sourceDir: string,
    signal?: AbortSignal,
  ): Promise<NormalizedSegment>;
  concatForPlayback(
    inputPaths: string[],
    outputPath: string,
    signal?: AbortSignal,
  ): Promise<void>;
  probeDurationSeconds(filePath: string, signal?: AbortSignal): Promise<number>;
  updateProgress(): Promise<unknown>;
  claim: PersonalMediaClaim;
};

type DiarizedSourceInput = {
  job: PersonalMediaUploadJobRecord;
  source: PersonalRecordingSourceRecord;
  segments: PersonalRecordingSegmentRecord[];
  sourceDir: string;
  signal?: AbortSignal;
  allowProviderCall: boolean;
};

type DiarizedSourceResult = {
  audioPath: string;
  durationSeconds: number;
  failedChunks: 0;
  segments: TranscriptSegment[];
};

const ERROR_CLASS_MAX_LENGTH = 80;
// Encoder padding and probe rounding make the provider's reported length
// differ slightly from the probed sum, so only a clear shortfall means the
// single encode lost audio.
const COVERAGE_TOLERANCE_SECONDS = 5;

/**
 * The provider input could not be built from this recording's own audio, for
 * example originals with mixed sample rates or a truncated final upload. The
 * per-segment path never reads the originals this way, so it can still succeed.
 */
class DiarizationInputError extends Error {
  override readonly name = "DiarizationInputError";

  constructor(cause: unknown) {
    super("Diarization input could not be prepared", { cause });
  }
}

const toInputError = (error: unknown): never => {
  throw new DiarizationInputError(error);
};

// Only the class name is logged: error messages can carry file paths or
// provider detail.
const errorClassOf = (value: unknown) =>
  value instanceof Error
    ? value.name.slice(0, ERROR_CLASS_MAX_LENGTH)
    : undefined;

/**
 * Decodes every original upload in one encode so provider offsets share one
 * sample clock. Stream-copy joining the normalized MP3s drifted about five
 * seconds per hour, so boundaries come from probing the originals instead.
 */
async function buildProviderInput(
  sourcePaths: string[],
  declaredSeconds: number[],
  outputPath: string,
  deps: DiarizedSourceDeps,
  signal?: AbortSignal,
) {
  const listPath = `${outputPath}.txt`;
  await fs.writeFile(
    listPath,
    sourcePaths.map((p) => `file '${quoteFfmpegConcatPath(p)}'`).join("\n"),
  );
  await runFfmpegCommand(
    ffmpeg()
      .input(listPath)
      .inputOptions(["-f", "concat", "-safe", "0"])
      .noVideo()
      .audioCodec("libmp3lame")
      .audioBitrate("64k")
      .audioChannels(1)
      .audioFrequency(16_000)
      .output(outputPath),
    signal,
  );
  const boundaries: number[] = [];
  let elapsedSeconds = 0;
  for (const [index, sourcePath] of sourcePaths.entries()) {
    boundaries.push(elapsedSeconds);
    const probed = await deps.probeDurationSeconds(sourcePath, signal);
    // The probe resolves 0 when ffprobe reports no duration; counting that
    // would shift every later turn into the wrong segment.
    elapsedSeconds +=
      Number.isFinite(probed) && probed > 0 ? probed : declaredSeconds[index];
  }
  return { boundaries, expectedSeconds: elapsedSeconds };
}

// Words with no labels at all mean the diarizer did not run, and every remote
// voice would collapse into one confidently wrong "Speaker 1".
const hasNoSpeakerLabels = (words: DiarizedWord[]) =>
  words.length > 0 && words.every((w) => w.speaker === undefined);

async function diarizeSource(
  input: DiarizedSourceInput,
  sourcePaths: string[],
  deps: DiarizedSourceDeps,
): Promise<DiarizationCheckpoint> {
  const audioPath = path.join(input.sourceDir, "diarization-input.mp3");
  const { boundaries, expectedSeconds } = await buildProviderInput(
    sourcePaths,
    input.segments.map((s) => s.durationMillis / MILLIS_PER_SECOND),
    audioPath,
    deps,
    input.signal,
  ).catch(toInputError);
  const result = await requestDiarization({
    audioPath,
    signal: input.signal,
  }).catch((error: unknown) => {
    // Every provider fault arrives as DeepgramRequestError. Anything else is a
    // local failure around the request, in practice the input file failing to
    // open, and is treated as the input being unavailable.
    if (error instanceof DeepgramRequestError) throw error;
    return toInputError(error);
  });
  // A short result would stamp later turns early and drop the rest of the
  // system audio, and the checkpoint would make that permanent.
  if (result.audioSeconds < expectedSeconds - COVERAGE_TOLERANCE_SECONDS) {
    throw new DiarizationInputError(
      new Error("Diarization result is shorter than its input"),
    );
  }
  if (hasNoSpeakerLabels(result.words)) {
    throw new DiarizationInputError(
      new Error("Diarization result has no speaker labels"),
    );
  }
  const segmentStartedAt = input.segments.map((s) => s.startedAt);
  return {
    version: CHECKPOINT_VERSION,
    provider: "deepgram",
    model: DEEPGRAM_MODEL,
    requestId: result.requestId,
    audioSeconds: result.audioSeconds,
    diarizerArch: result.diarizerArch,
    turns: buildSpeakerTurns(result.words).map((turn) => ({
      speakerIndex: turn.speakerIndex,
      text: turn.text,
      startedAt: mapOffsetToWallClock({
        offsetSeconds: turn.startSeconds,
        boundaries,
        segmentStartedAt,
        fallbackStartedAt: input.job.createdAt,
      }),
    })),
  };
}

/**
 * Resolves to undefined when there is no saved checkpoint and the provider may
 * not be called, so the caller uses the per-segment path instead.
 */
export async function processDiarizedRecordingSource(
  input: DiarizedSourceInput,
  deps: DiarizedSourceDeps,
): Promise<DiarizedSourceResult | undefined> {
  const { job, source, segments, sourceDir, signal } = input;
  const key = buildDiarizationCheckpointKey(job, source.sourceId);
  // The key is not attempt-scoped, so a checkpoint that does not parse would
  // fail every later attempt; treating it as missing lets it be replaced.
  let checkpoint = diarizationCheckpointSchema.safeParse(
    await fetchJsonFromS3<unknown>(key, signal),
  ).data;
  if (!checkpoint && !input.allowProviderCall) return undefined;
  const normalized: NormalizedSegment[] = [];
  for (const segment of segments) {
    normalized.push(
      await deps.downloadAndNormalize(segment, sourceDir, signal),
    );
  }
  const audioPath = path.join(sourceDir, "audio.mp3");
  await deps.concatForPlayback(
    normalized.map((n) => n.audioPath),
    audioPath,
    signal,
  );
  if (!checkpoint) {
    checkpoint = await diarizeSource(
      input,
      normalized.map((n) => n.sourcePath),
      deps,
    );
    const saved = await uploadObjectToS3(
      key,
      JSON.stringify(checkpoint),
      "application/json",
      { signal },
    );
    if (!saved) throw new Error("Diarization checkpoint could not be saved.");
  }
  // No new transcript key is written. A segment that already has a key from an
  // earlier per-segment attempt keeps it, and that key points at a genuine
  // transcript of that segment, so a later per-segment fallback may reuse it or
  // re-transcribe.
  for (const segment of segments) {
    if (segment.status !== "processed") {
      await markPersonalRecordingUploadSegmentProcessed(
        segment,
        {},
        deps.claim,
      );
    }
  }
  await deps.updateProgress();
  return {
    audioPath,
    durationSeconds: normalized.reduce((sum, n) => sum + n.durationSeconds, 0),
    failedChunks: 0,
    segments: checkpoint.turns.map((turn) => {
      const speaker = `Speaker ${turn.speakerIndex}`;
      return {
        userId: `${diarizedSpeakerIdPrefix(job)}${turn.speakerIndex}`,
        username: speaker,
        displayName: speaker,
        startedAt: turn.startedAt,
        text: turn.text,
        source: "desktop_recording",
      };
    }),
  };
}

function logDiarizationFailure(
  job: PersonalMediaUploadJobRecord,
  source: PersonalRecordingSourceRecord,
  error: DeepgramRequestError,
) {
  console.error("DeepgramDiarizationFailed", {
    uploadId: job.uploadId,
    sourceId: source.sourceId,
    providerStatus: error.providerStatus,
    terminal: error.terminal,
    errorClass: errorClassOf(error),
    causeClass: errorClassOf(error.cause),
  });
}

// No alarm watches this token: it is a property of one recording's audio, not
// a provider outage, and the recording still completes without speaker labels.
function logDiarizationInputFailure(
  job: PersonalMediaUploadJobRecord,
  source: PersonalRecordingSourceRecord,
  error: DiarizationInputError,
) {
  console.error("DiarizationInputFailed", {
    uploadId: job.uploadId,
    sourceId: source.sourceId,
    errorClass: errorClassOf(error.cause),
  });
}

const UPLOAD_PARTICIPANT_ROSTER =
  "Uploaded personal media. Speaker identities may be unknown.";

export const DIARIZED_PARTICIPANT_ROSTER =
  'Recorded with Chronote Desktop. "Me" is the person who made the recording. "Speaker 1", "Speaker 2" and so on are other people on the call, separated automatically by voice. A label is consistent within this recording but may sometimes be attached to the wrong person. Their names are unknown: refer to them by label and do not invent names. Lines from "Me" cover up to a minute of speech each and are stamped at the start of that minute, so within a minute the order of "Me" and other speakers is approximate.';

export const participantRosterFor = (diarized?: boolean) =>
  diarized ? DIARIZED_PARTICIPANT_ROSTER : UPLOAD_PARTICIPANT_ROSTER;

/**
 * Resolves to undefined when the per-segment path should handle the source:
 * diarization is off, the source is not system audio, the final attempt has no
 * checkpoint, Deepgram failed, or the provider input could not be built.
 * Speaker separation is optional, so any of those falls back in the same
 * attempt rather than spending a retry.
 */
export async function diarizeRecordingSourceIfEnabled(
  input: DiarizedSourceInput,
  deps: DiarizedSourceDeps,
): Promise<DiarizedSourceResult | undefined> {
  if (input.source.kind !== "system_output") return undefined;
  if (!(await isDesktopDiarizationEnabled())) return undefined;
  try {
    return await processDiarizedRecordingSource(input, deps);
  } catch (error) {
    input.signal?.throwIfAborted();
    if (error instanceof DiarizationInputError) {
      logDiarizationInputFailure(input.job, input.source, error);
      return undefined;
    }
    if (!(error instanceof DeepgramRequestError)) throw error;
    logDiarizationFailure(input.job, input.source, error);
    return undefined;
  }
}

export const isDiarizedTranscript = (
  job: PersonalMediaUploadJobRecord,
  segments: TranscriptSegment[],
) => segments.some((segment) => isDiarizedSpeakerId(job, segment.userId));
