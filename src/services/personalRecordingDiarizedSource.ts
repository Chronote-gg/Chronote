import { promises as fs } from "node:fs";
import path from "node:path";
import ffmpeg from "fluent-ffmpeg";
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
  DeepgramRequestError,
  mapOffsetToWallClock,
  requestDiarization,
} from "./deepgramDiarizationService";
import { markPersonalRecordingUploadSegmentProcessed } from "./personalMediaUploadService";
import { fetchJsonFromS3, uploadObjectToS3 } from "./storageService";

export type DiarizationCheckpoint = {
  version: 1;
  provider: "deepgram";
  model: "nova-3";
  requestId: string;
  audioSeconds: number;
  diarizerArch?: string;
  turns: Array<{ speakerIndex: number; startedAt: string; text: string }>;
};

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

export type DiarizedSourceDeps = {
  downloadAndNormalize(
    segment: PersonalRecordingSegmentRecord,
    sourceDir: string,
    signal?: AbortSignal,
  ): Promise<{ audioPath: string; durationSeconds: number }>;
  concatForPlayback(
    inputPaths: string[],
    outputPath: string,
    signal?: AbortSignal,
  ): Promise<void>;
  probeDurationSeconds(filePath: string, signal?: AbortSignal): Promise<number>;
  updateProgress(): Promise<void>;
  claim: PersonalMediaClaim;
};

type DiarizedSourceInput = {
  job: PersonalMediaUploadJobRecord;
  source: PersonalRecordingSourceRecord;
  segments: PersonalRecordingSegmentRecord[];
  sourceDir: string;
  signal?: AbortSignal;
};

const CHECKPOINT_VERSION = 1;
const ERROR_CLASS_MAX_LENGTH = 80;

/**
 * Decodes every original upload in one encode so provider offsets share one
 * sample clock. Stream-copy joining the normalized MP3s drifted about five
 * seconds per hour, so boundaries come from probing the originals instead.
 */
async function buildProviderInput(
  sourcePaths: string[],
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
  for (const sourcePath of sourcePaths) {
    boundaries.push(elapsedSeconds);
    elapsedSeconds += await deps.probeDurationSeconds(sourcePath, signal);
  }
  return boundaries;
}

async function diarizeSource(
  input: DiarizedSourceInput,
  sourcePaths: string[],
  deps: DiarizedSourceDeps,
): Promise<DiarizationCheckpoint> {
  const audioPath = path.join(input.sourceDir, "diarization-input.mp3");
  const boundaries = await buildProviderInput(
    sourcePaths,
    audioPath,
    deps,
    input.signal,
  );
  const result = await requestDiarization({ audioPath, signal: input.signal });
  const segmentStartedAt = input.segments.map((s) => s.startedAt);
  return {
    version: CHECKPOINT_VERSION,
    provider: "deepgram",
    model: "nova-3",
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
      }),
    })),
  };
}

export async function processDiarizedRecordingSource(
  input: DiarizedSourceInput,
  deps: DiarizedSourceDeps,
): Promise<{
  audioPath: string;
  durationSeconds: number;
  failedChunks: 0;
  segments: TranscriptSegment[];
}> {
  const { job, source, segments, sourceDir, signal } = input;
  const normalized: Array<{ audioPath: string; durationSeconds: number }> = [];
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
  const key = buildDiarizationCheckpointKey(job, source.sourceId);
  let checkpoint = await fetchJsonFromS3<DiarizationCheckpoint>(key, signal);
  if (checkpoint?.version !== CHECKPOINT_VERSION) {
    // The normalizer leaves each original upload as `source` beside its MP3.
    const sourcePaths = normalized.map((n) =>
      path.join(path.dirname(n.audioPath), "source"),
    );
    checkpoint = await diarizeSource(input, sourcePaths, deps);
    const saved = await uploadObjectToS3(
      key,
      JSON.stringify(checkpoint),
      "application/json",
      { signal },
    );
    if (!saved) throw new Error("Diarization checkpoint could not be saved.");
  }
  // No transcript key is stored, so a later per-segment fallback re-transcribes
  // these segments instead of treating them as cached.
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

export function logDiarizationFailure(
  job: PersonalMediaUploadJobRecord,
  source: PersonalRecordingSourceRecord,
  error: unknown,
) {
  const providerError =
    error instanceof DeepgramRequestError ? error : undefined;
  console.error("DeepgramDiarizationFailed", {
    uploadId: job.uploadId,
    sourceId: source.sourceId,
    providerStatus: providerError?.providerStatus,
    terminal: providerError?.terminal,
    errorClass:
      error instanceof Error
        ? error.name.slice(0, ERROR_CLASS_MAX_LENGTH)
        : "unknown",
  });
}
