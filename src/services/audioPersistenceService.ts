import type { AudioSnippet, SpeakerTrackFile } from "../types/audio";
import type { MeetingData } from "../types/meeting-data";
import { BYTES_PER_SAMPLE, CHANNELS, RECORD_SAMPLE_RATE } from "../constants";
import { PassThrough } from "node:stream";
import { config } from "./configService";
import * as fs from "node:fs";
import path from "node:path";
import ffmpeg from "fluent-ffmpeg";
import { ChildProcess } from "node:child_process";
import {
  getMeetingProcessingSignal,
  runMeetingProcessingEffect,
} from "./meetingProcessingLifetime";
import {
  ensureMeetingTempDir,
  ensureMeetingTempDirSync,
  getMeetingTempDir,
} from "./tempFileService";
import { renderMixedPcmTracks } from "./mixedPcmService";

function getSpeakerTrackDir(meeting: MeetingData): string {
  if (meeting.audioData.speakerTrackDir) {
    return meeting.audioData.speakerTrackDir;
  }
  const dir = path.join(getMeetingTempDir(meeting), "t");
  meeting.audioData.speakerTrackDir = dir;
  return dir;
}

function getSpeakerTracks(meeting: MeetingData): Map<string, SpeakerTrackFile> {
  if (!meeting.audioData.speakerTracks) {
    meeting.audioData.speakerTracks = new Map();
  }
  return meeting.audioData.speakerTracks;
}

function getOrCreateSpeakerTrack(
  meeting: MeetingData,
  userId: string,
): SpeakerTrackFile {
  const tracks = getSpeakerTracks(meeting);
  const existing = tracks.get(userId);
  if (existing) return existing;
  const dir = getSpeakerTrackDir(meeting);
  const track: SpeakerTrackFile = {
    userId,
    filePath: path.join(dir, `t_${userId}.pcm`),
    lastEndMs: 0,
    source: "voice",
    writeFailed: false,
    writeFailureCount: 0,
  };
  tracks.set(userId, track);
  return track;
}

export async function persistSnippetSpeakerTrack(
  meeting: MeetingData,
  snippet: AudioSnippet,
) {
  if (
    (meeting.sessionMode === "meeting" && config.storage.notesFinishFunction) ||
    snippet.chunks.length === 0
  )
    return;

  const buffer = Buffer.concat(snippet.chunks);
  const durationMs = Math.round(
    (buffer.length / (RECORD_SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE)) * 1000,
  );
  if (durationMs <= 0) return;

  const offsetMs = Math.max(0, snippet.timestamp - meeting.startTime.getTime());
  const track = getOrCreateSpeakerTrack(meeting, snippet.userId);
  const writeTask = async () => {
    await fs.promises.mkdir(getSpeakerTrackDir(meeting), { recursive: true });
    try {
      // O_APPEND ignores positional offsets on Linux, including offsets past EOF.
      const file = await fs.promises.open(
        track.filePath,
        fs.constants.O_RDWR | fs.constants.O_CREAT,
      );
      try {
        const gapMs = Math.max(0, offsetMs - track.lastEndMs);
        // Preserve the old writer's sample rounding and append order when timestamps overlap.
        const wholeBlocks = Math.floor(gapMs / 250);
        const gapFrames =
          wholeBlocks * (RECORD_SAMPLE_RATE / 4) +
          Math.floor(((gapMs % 250) / 1000) * RECORD_SAMPLE_RATE);
        const position =
          (await file.stat()).size + gapFrames * CHANNELS * BYTES_PER_SAMPLE;
        let written = 0;
        while (written < buffer.length) {
          const result = await file.write(
            buffer,
            written,
            buffer.length - written,
            position + written,
          );
          if (!result.bytesWritten)
            throw new Error("Speaker track write made no progress");
          written += result.bytesWritten;
        }
      } finally {
        await file.close();
      }
      track.lastEndMs = Math.max(track.lastEndMs, offsetMs + durationMs);
    } catch (error) {
      console.error(
        `Failed to persist speaker track for user ${snippet.userId}:`,
        error,
      );
      track.writeFailed = true;
      track.writeFailureCount = (track.writeFailureCount ?? 0) + 1;
    }
  };

  const chained = (track.writePromise ?? Promise.resolve())
    .catch((error) => {
      console.error(
        `Previous speaker track write failed for user ${snippet.userId}:`,
        error,
      );
      return undefined;
    })
    .then(writeTask);
  track.writePromise = chained;
  await track.writePromise;
}

type OutputCompletion = { kind: "closed" } | { kind: "failed"; error: Error };
const outputCompletions = new WeakMap<MeetingData, Promise<OutputCompletion>>();

export function openOutputFile(meeting: MeetingData) {
  const tempDir = ensureMeetingTempDirSync(meeting);
  const outputFileName = path.join(tempDir, "recording.mp3");
  meeting.audioData.outputFileName = outputFileName;

  meeting.audioData.audioPassThrough = new PassThrough();

  let complete: (result: OutputCompletion) => void = () => {};
  let started = false;
  let childClosed = false;
  let terminal: OutputCompletion | undefined;
  let resolveCompletion: (result: OutputCompletion) => void = () => {};
  function finishClosedOutput() {
    if (!terminal || (started && !childClosed)) return;
    resolveCompletion(terminal);
  }
  outputCompletions.set(
    meeting,
    new Promise((resolve) => {
      resolveCompletion = resolve;
      complete = (result) => {
        terminal ??= result;
        finishClosedOutput();
      };
    }),
  );
  try {
    meeting.audioData.ffmpegProcess = ffmpeg(meeting.audioData.audioPassThrough)
      .inputOptions([
        "-f s16le", // PCM format
        `-ar ${RECORD_SAMPLE_RATE}`, // Sample rate
        `-ac ${CHANNELS}`, // Number of audio channels
      ])
      .audioCodec("libmp3lame") // Use LAME codec for MP3
      .outputOptions([
        `-b:a 128k`, // Bitrate for lossy compression
        `-ac ${CHANNELS}`, // Ensure stereo output
        `-ar ${RECORD_SAMPLE_RATE}`, // Ensure output sample rate
      ])
      .toFormat("mp3") // Output format as MP3
      .on("start", () => {
        started = true;
        // Command errors can precede child death; only the pinned encoder's actual child closes output I/O.
        const child = Reflect.get(
          meeting.audioData.ffmpegProcess!,
          "ffmpegProc",
        );
        if (child instanceof ChildProcess)
          child.once("close", () => {
            childClosed = true;
            finishClosedOutput();
          });
      })
      .on("error", (err) => {
        complete({ kind: "failed", error: err });
        console.error("ffmpeg error:", err);
      })
      .on("end", () => complete({ kind: "closed" }));
    meeting.audioData.ffmpegProcess.save(outputFileName);
  } catch (error) {
    complete({ kind: "failed", error: error as Error });
    throw error;
  }
}

export function getMeetingOutputCompletion(meeting: MeetingData) {
  return outputCompletions.get(meeting);
}

function finishOutput(meeting: MeetingData): Promise<OutputCompletion> {
  // Terminal listeners were installed before save, including synchronous setup errors.
  const completion = outputCompletions.get(meeting);
  meeting.audioData.audioPassThrough?.end();
  if (completion) return completion;
  if (!meeting.audioData.ffmpegProcess)
    return Promise.resolve({ kind: "closed" });
  // An untracked encoder is not evidence that cleanup finished.
  return new Promise(() => {});
}

export async function closeOutputFile(meeting: MeetingData): Promise<void> {
  const result = await finishOutput(meeting);
  if (result.kind === "failed") throw result.error;
}

/** Partial startup cleanup is bounded; false retains owned work for later reconciliation. */
export async function closeFailedInitializationOutput(
  meeting: MeetingData,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      finishOutput(meeting).then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), 5_000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function waitForSpeakerTrackWrites(meeting: MeetingData) {
  const tracks = meeting.audioData.speakerTracks;
  if (!tracks || tracks.size === 0) return;
  const writes = Array.from(tracks.values())
    .map((track) => track.writePromise)
    .filter((promise): promise is Promise<void> => Boolean(promise));
  if (writes.length === 0) return;
  await Promise.all(writes);
}

export function buildMixedAudio(
  meeting: MeetingData,
  finishSignal?: AbortSignal,
): Promise<string | undefined> {
  return runMeetingProcessingEffect(meeting, () =>
    buildOwnedMixedAudio(meeting, finishSignal),
  );
}
async function buildOwnedMixedAudio(
  meeting: MeetingData,
  finishSignal?: AbortSignal,
): Promise<string | undefined> {
  const ownership = getMeetingProcessingSignal(meeting);
  const signal = finishSignal
    ? AbortSignal.any([ownership, finishSignal])
    : ownership;
  signal.throwIfAborted();
  const tracks = Array.from(meeting.audioData.speakerTracks?.values() ?? []);
  if (tracks.length === 0) return undefined;

  await ensureMeetingTempDir(meeting);
  signal.throwIfAborted();
  await waitForSpeakerTrackWrites(meeting);
  signal.throwIfAborted();

  const usable = tracks.filter((track) => {
    if (track.writeFailed) return false;
    if (!fs.existsSync(track.filePath)) return false;
    try {
      const stats = fs.statSync(track.filePath);
      return stats.size > 0;
    } catch {
      return false;
    }
  });
  if (usable.length === 0) return undefined;

  const filename = path.join(getMeetingTempDir(meeting), "recording_mixed.mp3");
  return await renderMixedPcmTracks(usable, filename, signal);
}
