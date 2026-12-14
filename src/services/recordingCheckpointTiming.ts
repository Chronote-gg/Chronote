import type { RecordingCoverage } from "../types/recordingCheckpoint";
import {
  decodedRtpStep,
  MAX_NEIGHBOR_AGE_MS,
  RTP_TICKS_PER_MS,
  type VoicePacketTiming,
} from "../utils/daveLossTiming";

type SampleEnd = {
  offsetMs: number;
  rtp?: VoicePacketTiming;
  decodedTicks: number;
};

export type PieceTiming = {
  sourceId: string;
  intervals: Extract<RecordingCoverage, { kind: "known" }>["intervals"];
  observedFirstOffsetMs: number;
  observedLastOffsetMs: number;
  maxCursorAdjustmentMs: number;
  pendingGap?: {
    ms: number;
    firstArrivalMs: number;
    expectedArrivalMs: number;
  };
};

// Only the tail of the open piece is mutable. A decoder backlog alone
// cannot prove the pause was inserted, so require both clocks to catch up.
function recoverDelayedRun(
  piece: PieceTiming,
  offsetMs: number,
  arrivalMs: number,
) {
  const gap = piece.pendingGap;
  if (!gap) return 0;
  const tail = piece.intervals.at(-1);
  if (
    !tail ||
    offsetMs < piece.observedLastOffsetMs ||
    offsetMs - tail.startOffsetMs > MAX_NEIGHBOR_AGE_MS ||
    arrivalMs - gap.firstArrivalMs > MAX_NEIGHBOR_AGE_MS
  ) {
    piece.pendingGap = undefined;
    return 0;
  }
  if (
    tail.startOffsetMs + tail.durationMs - offsetMs < gap.ms ||
    gap.expectedArrivalMs + tail.durationMs < arrivalMs
  )
    return 0;
  piece.pendingGap = undefined;
  const before = piece.intervals.at(-2);
  if (before) {
    before.durationMs += tail.durationMs;
    piece.intervals.pop();
  } else {
    tail.startOffsetMs -= gap.ms;
  }
  return gap.ms;
}

export function createCheckpointTiming(startedAt: number) {
  const ends = new Map<string, SampleEnd>();
  const totals = { candidates: 0, correctedGaps: 0, correctedMs: 0 };

  function place(
    piece: PieceTiming,
    offsetMs: number,
    rtp?: VoicePacketTiming,
  ) {
    const previous = ends.get(piece.sourceId);
    const earliest = previous?.offsetMs ?? 0;
    const gapMs = offsetMs - earliest;
    if (previous?.rtp && rtp) {
      const step = decodedRtpStep(previous.rtp, previous.decodedTicks, rtp);
      if (step === "adjacent") {
        const correction = recoverDelayedRun(piece, offsetMs, rtp.receivedAtMs);
        if (correction > 0) {
          totals.correctedGaps++;
          totals.correctedMs += correction;
          piece.maxCursorAdjustmentMs = Math.max(
            piece.maxCursorAdjustmentMs,
            correction,
          );
        }
        return earliest - correction;
      }
      if (step === "delayed" && gapMs > 0 && gapMs <= MAX_NEIGHBOR_AGE_MS) {
        piece.pendingGap = {
          ms: gapMs,
          firstArrivalMs: rtp.receivedAtMs,
          expectedArrivalMs:
            previous.rtp.receivedAtMs +
            previous.decodedTicks / RTP_TICKS_PER_MS,
        };
        totals.candidates++;
        return offsetMs;
      }
    }
    piece.pendingGap = undefined;
    piece.maxCursorAdjustmentMs = Math.max(piece.maxCursorAdjustmentMs, -gapMs);
    return Math.max(offsetMs, earliest);
  }

  function append(
    piece: PieceTiming,
    at: number,
    decodedTicks: number,
    rtp?: VoicePacketTiming,
  ) {
    const offsetMs = at - startedAt;
    const startOffsetMs = place(piece, offsetMs, rtp);
    piece.observedLastOffsetMs = offsetMs;
    const durationMs = decodedTicks / RTP_TICKS_PER_MS;
    const last = piece.intervals.at(-1);
    if (last && last.startOffsetMs + last.durationMs === startOffsetMs)
      last.durationMs += durationMs;
    else
      piece.intervals.push({
        sourceId: piece.sourceId,
        startOffsetMs,
        durationMs,
      });
    ends.set(piece.sourceId, {
      offsetMs: startOffsetMs + durationMs,
      rtp,
      decodedTicks,
    });
  }
  return { append, snapshot: () => ({ ...totals }) };
}
