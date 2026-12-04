/** @jest-environment node */
import {
  readRecoveryContent,
  recoveredTranscriptionOutcome,
} from "../../src/services/meetingRecoveryContent";
import { pcmArtifact, recoveryFixture } from "./meetingRecoveryFixtures";

test.each([false, true])(
  "recovers the legacy snapshot and verified later deltas with a missing delta=%s",
  async (missing) => {
    const f = await recoveryFixture("Legacy settled snippet", {
      transcriptDeltas: (base) =>
        ["First new settled snippet", "Second new settled snippet"].map(
          (text, i) => ({
            ...base,
            entries: [
              {
                ...base.entries[0],
                text,
                timestamp: base.entries[0].timestamp + (i + 1) * 1000,
              },
            ],
          }),
        ),
    });
    const signal = new AbortController().signal;
    if (missing) {
      const { manifest } = await f.reader.read(
        f.claim.history.checkpoint!,
        signal,
      );
      const delta = manifest.artifacts.find(
        ({ kind, sequence }) =>
          kind === "transcription_delta" && sequence === 2,
      );
      expect(f.objects.delete(delta!.object.key)).toBe(true);
    }

    const recovered = await readRecoveryContent(
      f.claim.history,
      f.reader,
      signal,
    );
    expect(recovered.entries?.map(({ text }) => text)).toEqual([
      "Legacy settled snippet",
      ...(missing ? [] : ["First new settled snippet"]),
      "Second new settled snippet",
    ]);
    expect(recovered.missing).toHaveLength(missing ? 1 : 0);
    expect(recoveredTranscriptionOutcome(recovered, false)).toBe(
      missing ? "partial" : "ready",
    );
  },
);

test.each([
  [1200, false, "ready"],
  [1400, false, "ready"],
  [1401, false, "partial"],
  [1200, true, "partial"],
] as const)(
  "adds 600 ms of DAVE loss to a %s ms missing audio piece with unmeasured loss=%s",
  async (missingMs, unmeasured, expected) => {
    const f = await recoveryFixture("Saved speech", {
      artifacts: [
        pcmArtifact("user:123", 0, Buffer.alloc(192 * missingMs), [
          { startOffsetMs: 0, durationMs: missingMs },
        ]),
      ],
      context: (context) => {
        context.captureIncomplete = unmeasured;
      },
    });
    const signal = new AbortController().signal;
    const history = {
      ...f.claim.history,
      audioLoss: { daveUpperBoundMs: 600 },
    };
    const { manifest } = await f.reader.read(history.checkpoint!, signal);
    const audio = manifest.artifacts.find(({ kind }) => kind === "audio")!;
    expect(f.objects.delete(audio.object.key)).toBe(true);

    const recovered = await readRecoveryContent(history, f.reader, signal);
    expect(recovered.audioLoss).toEqual({
      daveUpperBoundMs: 600,
      missingCheckpointAudioMs: missingMs,
      unmeasuredCaptureLoss: unmeasured ? true : undefined,
    });
    expect(recoveredTranscriptionOutcome(recovered, false)).toBe(expected);
    expect(recoveredTranscriptionOutcome(recovered, true)).toBe("partial");
  },
);
