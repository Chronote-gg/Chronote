import { promises as fs } from "node:fs";
import ffmpeg from "fluent-ffmpeg";
import {
  quoteFfmpegConcatPath,
  runFfmpegCommand,
} from "../audio/ffmpegLifecycle";

export const runFfmpeg = (
  inputPath: string,
  outputPath: string,
  signal?: AbortSignal,
) =>
  runFfmpegCommand(
    ffmpeg(inputPath)
      .noVideo()
      .audioCodec("libmp3lame")
      .audioBitrate("64k")
      .audioChannels(1)
      .audioFrequency(16_000)
      .output(outputPath),
    signal,
  );

export const mixAudioFiles = async (
  inputPaths: string[],
  outputPath: string,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  if (inputPaths.length === 0)
    throw new Error("No audio files were available to mix.");
  if (inputPaths.length === 1) {
    await fs.copyFile(inputPaths[0], outputPath);
    signal?.throwIfAborted();
    return;
  }
  let command = ffmpeg();
  for (const inputPath of inputPaths) command = command.input(inputPath);
  await runFfmpegCommand(
    command
      .complexFilter([
        `amix=inputs=${inputPaths.length}:duration=longest:dropout_transition=0`,
      ])
      .audioCodec("libmp3lame")
      .audioBitrate("64k")
      .audioChannels(1)
      .audioFrequency(16_000)
      .output(outputPath),
    signal,
  );
};

export const probeMediaDurationSeconds = (
  filePath: string,
  signal?: AbortSignal,
) =>
  new Promise<number>((resolve, reject) => {
    signal?.throwIfAborted();
    ffmpeg.ffprobe(filePath, (error, metadata) => {
      if (error) {
        reject(error);
        return;
      }
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      resolve(Math.max(0, metadata.format.duration ?? 0));
    });
  });

export const concatAudioFiles = async (
  inputPaths: string[],
  outputPath: string,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  if (inputPaths.length === 0) {
    throw new Error("No recording segments were available to assemble.");
  }
  if (inputPaths.length === 1) {
    await fs.copyFile(inputPaths[0], outputPath);
    return;
  }
  const listPath = `${outputPath}.txt`;
  await fs.writeFile(
    listPath,
    inputPaths
      .map((inputPath) => `file '${quoteFfmpegConcatPath(inputPath)}'`)
      .join("\n"),
  );
  await runFfmpegCommand(
    ffmpeg()
      .input(listPath)
      .inputOptions(["-f", "concat", "-safe", "0"])
      .outputOptions(["-c", "copy"])
      .output(outputPath),
    signal,
  );
};
