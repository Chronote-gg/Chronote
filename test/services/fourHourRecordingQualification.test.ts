/** @jest-environment node */
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { FOUR_HOUR_MEETING_DURATION_MS } from "../../src/constants";
import { LIFECYCLE } from "../../src/services/lifecycleTiming";
import {
  readRecoveryContent,
  recoverTranscript,
} from "../../src/services/meetingRecoveryContent";
import { renderCheckpointRecording } from "../../src/services/recoveryTranscriptionProcessing";
import { transcribeContentSnippet } from "../../src/services/transcriptionService";
import { pcmArtifact, recoveryFixture } from "./meetingRecoveryFixtures";

jest.mock("../../src/services/transcriptionService", () => ({
  ...jest.requireActual("../../src/services/transcriptionService"),
  transcribeContentSnippet: jest.fn(async () => ({
    status: "succeeded",
    text: "Synthetic recovered speech.",
  })),
}));

const fullRecording = process.env.TEST_FOUR_HOUR_RECORDING === "1";
const durationMs = fullRecording ? FOUR_HOUR_MEETING_DURATION_MS : 10_000;
const renderDeadlineMs = 15 * 60 * 1000;

function tone(frequency: number, durationMs: number) {
  const pcm = Buffer.alloc(durationMs * 192);
  for (let frame = 0; frame < pcm.byteLength / 4; frame++) {
    const value = Math.round(
      5000 * Math.sin((2 * Math.PI * frequency * frame) / 48000),
    );
    pcm.writeInt16LE(value, frame * 4);
    pcm.writeInt16LE(value, frame * 4 + 2);
  }
  return pcm;
}

function sampleRms(recording: string, seconds: number) {
  const samples = execFileSync("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-ss",
    String(seconds),
    "-i",
    recording,
    "-t",
    "0.15",
    "-ac",
    "1",
    "-f",
    "f32le",
    "pipe:1",
  ]);
  expect(samples.byteLength).toBeGreaterThan(0);
  let squares = 0;
  for (let i = 0; i < samples.byteLength; i += 4)
    squares += samples.readFloatLE(i) ** 2;
  return Math.sqrt(squares / (samples.byteLength / 4));
}

test(
  "recovers overlap and renders speech on both sides of a long quiet stretch",
  async () => {
    const directory = await mkdtemp(
      path.join(tmpdir(), "long-checkpoint-render-"),
    );
    try {
      const parts = [
        { source: "user:123", sequence: 0, offset: 0, length: 2000, hz: 440 },
        {
          source: "user:123",
          sequence: 1,
          offset: durationMs - 2000,
          length: 2000,
          hz: 440,
        },
        { source: "user:456", sequence: 0, offset: 800, length: 1500, hz: 700 },
        {
          source: "user:456",
          sequence: 1,
          offset: durationMs - 1500,
          length: 1500,
          hz: 700,
        },
      ];
      const f = await recoveryFixture("", {
        artifacts: parts.map(({ source, sequence, offset, length, hz }) =>
          pcmArtifact(source, sequence, tone(hz, length), [
            { startOffsetMs: offset, durationMs: length },
          ]),
        ),
        context: (context) => {
          if (context.settings.availability !== "available")
            throw new Error("Missing fixture settings");
          context.settings.value.premiumTranscription.cleanupEnabled = false;
        },
      });
      const signal = AbortSignal.timeout(renderDeadlineMs);
      const checkpoint = await readRecoveryContent(
        f.claim.history,
        f.reader,
        signal,
      );
      const recoverStarted = performance.now();
      const recovered = await recoverTranscript(
        checkpoint,
        f.reader,
        signal,
        (run) => run(),
      );
      const recoveryMs = performance.now() - recoverStarted;
      const origin = Date.parse(f.claim.history.timestamp);
      expect(
        recovered.segments.map(({ userId, startedAt }) => [
          userId,
          Date.parse(startedAt) - origin,
        ]),
      ).toEqual([
        ["123", 0],
        ["456", 800],
        ["123", durationMs - 2000],
        ["456", durationMs - 1500],
      ]);
      expect(
        jest
          .mocked(transcribeContentSnippet)
          .mock.calls.map(([, input]) =>
            input.chunks.reduce((sum, pcm) => sum + pcm.length, 0),
          )
          .sort((a, b) => a - b),
      ).toEqual([288000, 288000, 384000, 384000]);

      const renderStarted = performance.now();
      const output = await renderCheckpointRecording(
        checkpoint,
        f.reader,
        directory,
        signal,
      );
      const renderMs = performance.now() - renderStarted;
      expect(output).toBeDefined();
      const recording = output!;
      const actualSeconds = Number(
        execFileSync(
          "ffprobe",
          [
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "csv=p=0",
            recording,
          ],
          { encoding: "utf8" },
        ),
      );
      expect(Math.abs(actualSeconds - durationMs / 1000)).toBeLessThan(0.1);
      const solo = sampleRms(recording, 0.25);
      expect(solo).toBeGreaterThan(0.08);
      expect(sampleRms(recording, 1.0)).toBeGreaterThan(solo * 1.25);
      expect(sampleRms(recording, durationMs / 2000)).toBeLessThan(0.001);
      expect(sampleRms(recording, durationMs / 1000 - 1.25)).toBeGreaterThan(
        solo * 1.25,
      );

      if (fullRecording) {
        const files = await Promise.all(
          (await readdir(directory)).map((name) =>
            stat(path.join(directory, name)),
          ),
        );
        const allocatedBytes = files.reduce(
          (total, file) => total + file.blocks * 512,
          0,
        );
        expect(allocatedBytes).toBeGreaterThan(0);
        expect(allocatedBytes).toBeLessThan(10 * 1024 ** 3);
        console.log(
          JSON.stringify({
            qualification: "synthetic checkpoint recovery and render",
            durationMs,
            recoveryMs: Math.round(recoveryMs),
            renderMs: Math.round(renderMs),
            allocatedBytes,
            logicalBytes: files.reduce((total, file) => total + file.size, 0),
          }),
        );
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  renderDeadlineMs + 10_000,
);

test("refuses a track that would extend beyond four hours and the close grace", async () => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "checkpoint-render-bound-"),
  );
  try {
    const f = await recoveryFixture("", {
      artifacts: [
        pcmArtifact("user:123", 0, tone(440, 1000), [
          {
            startOffsetMs:
              FOUR_HOUR_MEETING_DURATION_MS + LIFECYCLE.leaseCapGraceMs,
            durationMs: 1000,
          },
        ]),
      ],
    });
    const signal = new AbortController().signal;
    const checkpoint = await readRecoveryContent(
      f.claim.history,
      f.reader,
      signal,
    );
    await expect(
      renderCheckpointRecording(checkpoint, f.reader, directory, signal),
    ).rejects.toThrow("Finalized PCM exceeds recording duration");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
