/** @jest-environment node */
import {
  readRecoveryContent,
  recoveredTranscriptionOutcome,
} from "../../src/services/meetingRecoveryContent";
import { recoveryFixture } from "./meetingRecoveryFixtures";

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
