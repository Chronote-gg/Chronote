import { promises as fs } from "node:fs";
import path from "node:path";
import ffmpeg from "fluent-ffmpeg";
import { runFfmpegCommand } from "../audio/ffmpegLifecycle";
import {
  PERSONAL_UPLOAD_TRANSCRIPTION_CHUNK_SECONDS,
  TRANSCRIPTION_FAILURE_PLACEHOLDER,
} from "../constants";
import type { PersonalMediaUploadJobRecord } from "../types/db";
import { resolveGlobalModel } from "./modelChoiceService";
import { probeMediaDurationSeconds, runFfmpeg } from "./personalUploadAudio";
import {
  acceptsPartialTranscription,
  buildProviderFailureObservation,
  personalUploadSignal,
} from "./personalUploadAttempt";
import { downloadObjectToFile } from "./storageService";
import { transcribePersonalUploadFile } from "./personalUploadTranscriptionRequest";

type PersonalTranscriptionResult = {
  text: string;
  failedChunks: number;
};

export const normalizeTranscriptionText = (text: string) => {
  const trimmed = text.trim();
  return trimmed === TRANSCRIPTION_FAILURE_PLACEHOLDER ? "" : trimmed;
};

export const downloadAndNormalizeMedia = async (
  sourceS3Key: string,
  workDir: string,
  signal?: AbortSignal,
) => {
  const sourcePath = path.join(workDir, "source");
  const audioPath = path.join(workDir, "audio.mp3");
  const downloaded = await downloadObjectToFile(
    sourceS3Key,
    sourcePath,
    signal,
  );
  signal?.throwIfAborted();
  if (!downloaded) throw new Error("Uploaded media could not be downloaded.");
  const durationSeconds = Math.round(
    await probeMediaDurationSeconds(sourcePath, signal),
  );
  await runFfmpeg(sourcePath, audioPath, signal);
  return { audioPath, durationSeconds };
};

const splitAudioFile = async (
  inputPath: string,
  outputDir: string,
  signal?: AbortSignal,
) => {
  const pattern = path.join(outputDir, "chunk-%03d.mp3");
  await runFfmpegCommand(
    ffmpeg(inputPath)
      .outputOptions([
        "-f",
        "segment",
        "-segment_time",
        String(PERSONAL_UPLOAD_TRANSCRIPTION_CHUNK_SECONDS),
        "-reset_timestamps",
        "1",
      ])
      .output(pattern),
    signal,
  );
  const chunkNames = (await fs.readdir(outputDir))
    .filter((name) => /^chunk-\d+\.mp3$/.test(name))
    .sort();
  return chunkNames.map((name) => path.join(outputDir, name));
};

export const resolveTranscriptionInputs = async (
  audioPath: string,
  workDir: string,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  const chunkDir = path.join(workDir, "chunks");
  await fs.mkdir(chunkDir, { recursive: true });
  const chunks = await splitAudioFile(audioPath, chunkDir, signal);
  if (chunks.length === 0) {
    throw new Error("Normalized audio could not be split for transcription.");
  }
  return chunks;
};

export const transcribeAudioFiles = async (
  filePaths: string[],
  acceptPartial: boolean,
  signal?: AbortSignal,
): Promise<PersonalTranscriptionResult> => {
  if (!filePaths.length) return { text: "", failedChunks: 0 };
  const model = await resolveGlobalModel("transcription", signal);
  const chunks: string[] = [];
  let failedChunks = 0;
  for (const filePath of filePaths) {
    let transcript: string;
    try {
      transcript = await transcribePersonalUploadFile(filePath, model, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (!acceptPartial) throw error;
      failedChunks += 1;
      console.error(
        "Personal upload transcription provider failed",
        buildProviderFailureObservation(error),
      );
      continue;
    }
    const usableText = normalizeTranscriptionText(transcript);
    if (usableText) chunks.push(usableText);
  }
  return { text: chunks.join("\n\n"), failedChunks };
};

export const transcribeNormalizedAudio = async (
  job: PersonalMediaUploadJobRecord,
  audioPath: string,
  workDir: string,
) => {
  const signal = personalUploadSignal(job);
  const transcriptionInputs = await resolveTranscriptionInputs(
    audioPath,
    workDir,
    signal,
  );
  return transcribeAudioFiles(
    transcriptionInputs,
    acceptsPartialTranscription(job),
    signal,
  );
};
