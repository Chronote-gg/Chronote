/** @jest-environment node */
jest.mock("dotenv", () => ({ config: () => ({ parsed: {} }) }));
import {
  fixture,
  input,
  digest,
  ownership,
} from "../fixtures/recordingCheckpoint";
import { createRecordingCheckpointCapture } from "../../src/services/recordingCheckpointCapture";
import type {
  RecordingCheckpoint,
  CheckpointArtifactInput,
} from "../../src/types/recordingCheckpoint";

function delta(sequence: number): CheckpointArtifactInput {
  const bytes = Buffer.from(JSON.stringify({ sequence }));
  return {
    kind: "transcription_delta",
    sourceId: "transcription_delta",
    sequence,
    contentType: "application/json",
    coverage: { kind: "unknown" },
    checksumSha256: digest(bytes),
    bytes,
  };
}

test("a failed delta does not advance the checkpoint past a partially verified batch", async () => {
  jest.useFakeTimers();
  const f = fixture();
  const producer = f.service.createProducerSession();
  const controller = new AbortController();
  const stopped = jest.fn();
  let checkpoint: RecordingCheckpoint | undefined;
  let failSecond = true;
  f.read.mockImplementation(async (key) => {
    if (
      failSecond &&
      key.includes("/transcription_delta/transcription_delta/2-")
    ) {
      failSecond = false;
      return undefined;
    }
    return f.objects.get(key);
  });
  const capture = createRecordingCheckpointCapture({
    startedAt: Date.now(),
    directory: "unused",
    remoteOnly: true,
    signal: controller.signal,
    stopCapture: stopped,
    commit: async (artifacts, signal) => {
      const result = await producer.flush({
        ...input,
        ownership,
        previous: checkpoint,
        artifacts,
        signal,
      });
      if (result.kind !== "committed") return false;
      checkpoint = result.checkpoint;
      return true;
    },
  });
  try {
    const initial = [delta(1), delta(2), delta(3)];
    for (const item of initial) expect(capture.queueContent(item)).toBe(true);
    await capture.settled();
    expect(failSecond).toBe(false);
    expect(checkpoint).toBeUndefined();
    expect(capture.pending().map(({ artifact }) => artifact)).toEqual(initial);
    expect(f.histories.get(ownership.guildId)?.[0].checkpoint).toBeUndefined();

    expect(capture.queueContent(delta(4))).toBe(true);
    await jest.advanceTimersByTimeAsync(1000);
    await capture.settled();
    const saved = f.histories.get(ownership.guildId)?.[0].checkpoint;
    if (!saved) throw new Error("Manifest missing");
    expect(saved.revision).toBe(2);
    const read = await f.service.read(saved);
    expect(read.missing).toEqual([]);
    expect(read.verified.map(({ sequence }) => sequence)).toEqual([1, 2, 3, 4]);
    expect(stopped).not.toHaveBeenCalled();
    expect(capture.pending()).toEqual([]);
  } finally {
    capture.retire();
    jest.useRealTimers();
  }
});
