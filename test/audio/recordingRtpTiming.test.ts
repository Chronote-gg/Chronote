/** @jest-environment node */
import { createRecordingCheckpointCapture } from "../../src/services/recordingCheckpointCapture";
import type { CheckpointArtifactInput } from "../../src/types/recordingCheckpoint";
import type { VoicePacketTiming } from "../../src/utils/daveLossTiming";

function voicePacket(index: number, receivedAtMs: number): VoicePacketTiming {
  return {
    sequence: (65535 + index) & 0xffff,
    timestamp: (0xffff_fc40 + 960 * index) >>> 0,
    ssrc: 7,
    marker: false,
    receivedAtMs,
  };
}

function recording() {
  const audio: CheckpointArtifactInput[] = [];
  const capture = createRecordingCheckpointCapture({
    directory: "unused",
    remoteOnly: true,
    startedAt: 0,
    signal: new AbortController().signal,
    stopCapture: (reason) => {
      throw new Error(reason);
    },
    commit: async (items) => {
      audio.push(...items);
      return true;
    },
  });
  function push(
    index: number,
    at: number,
    packet: VoicePacketTiming | null = voicePacket(index, at),
  ) {
    const chunk = Buffer.alloc(3840, index);
    expect(
      capture.push("speaker", chunk, at, undefined, packet ?? undefined),
    ).toBe(true);
    return chunk;
  }
  return { capture, push, audio };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(0);
});
afterEach(() => {
  jest.useRealTimers();
});

test("a delayed run that catches up removes only the added pause and preserves the PCM bytes", async () => {
  const { capture, push, audio } = recording();
  const chunks = [push(0, 0)];
  for (let i = 1; i <= 37; i++)
    chunks.push(push(i, 648 + Math.floor(((i - 1) * 11) / 36)));
  chunks.push(push(38, 760));
  expect(await capture.finish()).toBe(true);
  expect(audio).toHaveLength(1);
  expect(audio[0].bytes.equals(Buffer.concat(chunks))).toBe(true);
  expect(audio[0].coverage).toEqual({
    kind: "known",
    intervals: [{ sourceId: "speaker", startOffsetMs: 0, durationMs: 780 }],
  });
  expect(audio[0]).toMatchObject({
    timing: {
      observedFirstOffsetMs: 0,
      observedLastOffsetMs: 760,
      maxCursorAdjustmentMs: 628,
    },
  });
  expect(capture.rtpGapTiming).toEqual({
    candidates: 1,
    correctedGaps: 1,
    correctedMs: 628,
  });
  capture.releaseSettledBuffers();
});

test.each<[string, Partial<VoicePacketTiming> | null]>([
  ["marker", { marker: true }],
  ["stream change", { ssrc: 9 }],
  ["missing sequence", { sequence: 15 }],
  ["timestamp jump", { timestamp: 97000 }],
  ["backward arrival", { receivedAtMs: 150 }],
  ["unknown timing", null],
])("a burst cannot erase the pause after a %s", async (_reason, change) => {
  const { capture, push, audio } = recording();
  push(0, 0);
  push(1, 220);
  push(2, 221, change && { ...voicePacket(2, 221), ...change });
  for (let i = 3; i <= 18; i++) push(i, 222);
  expect(await capture.finish()).toBe(true);
  expect(audio[0].coverage).toEqual({
    kind: "known",
    intervals: [
      { sourceId: "speaker", startOffsetMs: 0, durationMs: 20 },
      { sourceId: "speaker", startOffsetMs: 220, durationMs: 360 },
    ],
  });
  expect(capture.rtpGapTiming.correctedGaps).toBe(0);
  capture.releaseSettledBuffers();
});

test.each<[string, number, number, number, number]>([
  ["no catch-up", 220, 8, 20, 0],
  ["incomplete catch-up", 220, 9, 0, 0],
  ["arrival beyond one second", 1100, 70, 0, 0],
  ["catch-up more than a second later", 220, 55, 20, 15],
])("keeps the measured pause with %s", async (_reason, at, n, step, tail) => {
  const { capture, push, audio } = recording();
  push(0, 0);
  for (let i = 1; i <= n; i++) push(i, at + (i - 1) * step);
  for (let i = 1; i <= tail; i++) push(n + i, at + (n - 1) * step);
  expect(await capture.finish()).toBe(true);
  expect(audio[0].coverage).toMatchObject({
    intervals: [{ durationMs: 20 }, { startOffsetMs: at }],
  });
  expect(capture.rtpGapTiming.correctedMs).toBe(0);
  capture.releaseSettledBuffers();
});

test("rotation seals a provisional gap before a later burst", async () => {
  const { capture, push, audio } = recording();
  push(0, 0);
  push(1, 220);
  await jest.advanceTimersByTimeAsync(30_000);
  expect(audio).toHaveLength(1);
  for (let i = 2; i <= 18; i++) push(i, 225);
  expect(await capture.finish()).toBe(true);
  expect(audio[0].coverage).toEqual({
    kind: "known",
    intervals: [
      { sourceId: "speaker", startOffsetMs: 0, durationMs: 20 },
      { sourceId: "speaker", startOffsetMs: 220, durationMs: 20 },
    ],
  });
  expect(capture.rtpGapTiming.correctedMs).toBe(0);
  capture.releaseSettledBuffers();
});

test("an Opus decode backlog alone cannot erase a network pause", async () => {
  const { capture, push, audio } = recording();
  push(0, 400, voicePacket(0, 0));
  for (let i = 1; i <= 18; i++) push(i, 640, voicePacket(i, 200 + i * 20));
  expect(await capture.finish()).toBe(true);
  expect(audio[0].coverage).toMatchObject({
    intervals: [
      { startOffsetMs: 400, durationMs: 20 },
      { startOffsetMs: 640, durationMs: 360 },
    ],
  });
  expect(capture.rtpGapTiming).toEqual({
    candidates: 1,
    correctedGaps: 0,
    correctedMs: 0,
  });
  capture.releaseSettledBuffers();
});

test("a delayed run starting in a new piece cannot rewrite the sealed piece", async () => {
  const { capture, push, audio } = recording();
  push(0, 29_900);
  await jest.advanceTimersByTimeAsync(30_000);
  expect(audio).toHaveLength(1);
  const sealed = structuredClone(audio[0].coverage);
  for (let i = 1; i <= 15; i++) push(i, 30_120);
  expect(await capture.finish()).toBe(true);
  expect(audio).toHaveLength(2);
  expect(audio[0].coverage).toEqual(sealed);
  expect(audio[1].coverage).toMatchObject({
    intervals: [{ startOffsetMs: 29_920, durationMs: 300 }],
  });
  expect(audio[1].timing?.observedFirstOffsetMs).toBe(30_120);
  expect(capture.rtpGapTiming).toEqual({
    candidates: 1,
    correctedGaps: 1,
    correctedMs: 200,
  });
  capture.releaseSettledBuffers();
});

test.each<[string, Partial<VoicePacketTiming>]>([
  ["marker", { marker: true }],
  ["clock jump", { timestamp: 100_000 }],
])(
  "a %s at the first delayed frame preserves silence despite catch-up",
  async (_reason, discontinuity) => {
    const { capture, push, audio } = recording();
    push(0, 0);
    push(1, 220, { ...voicePacket(1, 220), ...discontinuity });
    for (let i = 2; i <= 18; i++) push(i, 221);
    expect(await capture.finish()).toBe(true);
    expect(audio[0].coverage).toMatchObject({
      intervals: [{ durationMs: 20 }, { startOffsetMs: 220 }],
    });
    expect(capture.rtpGapTiming.candidates).toBe(0);
    capture.releaseSettledBuffers();
  },
);

test("catch-up follows variable Opus sample counts and leaves other sources alone", async () => {
  const { capture, audio } = recording();
  let ticks = 0;
  const lengths = [480, 120, 240, 480, 960, 1920, 2880, 960];
  for (const [i, size] of lengths.entries()) {
    const at = i === 0 ? 0 : 110;
    const packet = {
      ...voicePacket(i, at),
      timestamp: (0xffff_ff00 + ticks) >>> 0,
    };
    expect(
      capture.push("speaker", Buffer.alloc(size * 4), at, undefined, packet),
    ).toBe(true);
    if (i < 2)
      expect(capture.push("bot-playback", Buffer.alloc(3840), at)).toBe(true);
    ticks += size;
  }
  expect(await capture.finish()).toBe(true);
  expect(audio[0].coverage).toMatchObject({
    intervals: [{ startOffsetMs: 0, durationMs: ticks / 48 }],
  });
  expect(audio[1].coverage).toMatchObject({
    intervals: [
      { startOffsetMs: 0, durationMs: 20 },
      { startOffsetMs: 110, durationMs: 20 },
    ],
  });
  expect(capture.rtpGapTiming).toEqual({
    candidates: 1,
    correctedGaps: 1,
    correctedMs: 100,
  });
  capture.releaseSettledBuffers();
});
