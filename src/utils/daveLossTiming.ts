import type { VoiceReceiver } from "@discordjs/voice";
import type { MeetingData } from "../types/meeting-data";
import { AUDIO_LOSS_WARNING_MS } from "./captureIncomplete";

// The payload is unreadable after a failed decrypt. Use the RFC 7587 Opus maximum.
const OPUS_MAX_PACKET_MS = 120;

export type VoiceReceiverDiagnostics = NonNullable<
  ReturnType<VoiceReceiver["packetDiagnostics"]["get"]>
>;
export type VoicePacketTiming = NonNullable<VoiceReceiverDiagnostics["rtp"]>;

export type DaveLossTimingSummary = {
  adjacentDecodedPacketDurationCounts: Record<number, number>;
  rtpEstimateMs: number;
  rtpEstimatedPackets: number;
};

const RTP_TICKS_PER_MS = 48;
const MAX_NEIGHBOR_AGE_MS = 1000;
const OPUS_FRAME_TICKS = 120;

function follows(previous: VoicePacketTiming, next: VoicePacketTiming) {
  return (
    previous.ssrc === next.ssrc &&
    ((previous.sequence + 1) & 0xffff) === next.sequence &&
    next.receivedAtMs >= previous.receivedAtMs &&
    next.receivedAtMs - previous.receivedAtMs <= MAX_NEIGHBOR_AGE_MS
  );
}

function ticksBetween(previous: VoicePacketTiming, next: VoicePacketTiming) {
  return (next.timestamp - previous.timestamp) >>> 0;
}

export class DaveLossTiming {
  private previous?: VoicePacketTiming;
  private previousDecodedTicks?: number;
  private drops = 0;
  private eligible = false;
  private candidateTicks = 0;
  private longestIntervalTicks = 0;
  private candidate?: { ticks: number; packets: number };
  private leadingDecodedTicks = 0;

  constructor(private readonly summary: DaveLossTimingSummary) {}

  private sample(durationTicks: number) {
    const ms = durationTicks / RTP_TICKS_PER_MS;
    const counts = this.summary.adjacentDecodedPacketDurationCounts;
    counts[ms] = (counts[ms] ?? 0) + 1;
  }

  drop(timing?: VoicePacketTiming) {
    this.settleCandidate(timing);
    if (this.drops === 0) {
      const adjacent =
        this.previous && timing && follows(this.previous, timing);
      if (adjacent && this.previousDecodedTicks !== undefined)
        this.sample(this.previousDecodedTicks);
      this.leadingDecodedTicks = this.previousDecodedTicks ?? 0;
      this.eligible = Boolean(
        this.previous &&
        timing &&
        adjacent &&
        !timing.marker &&
        ticksBetween(this.previous, timing) === this.previousDecodedTicks,
      );
    } else {
      this.addInterval(timing);
    }
    this.drops++;
    this.previous = timing;
    this.previousDecodedTicks = undefined;
  }

  decoded(timing?: VoicePacketTiming, durationTicks?: number) {
    this.settleCandidate(timing);
    const validDuration =
      durationTicks !== undefined &&
      durationTicks > 0 &&
      durationTicks <= OPUS_MAX_PACKET_MS * RTP_TICKS_PER_MS &&
      durationTicks % OPUS_FRAME_TICKS === 0;
    if (this.drops > 0 && validDuration) {
      if (this.previous && timing && follows(this.previous, timing))
        this.sample(durationTicks);
      this.addInterval(timing);
      // Longer intervals may be DTX. Require cadence supported by a decoded neighbor.
      if (
        this.eligible &&
        this.longestIntervalTicks <=
          Math.max(durationTicks, this.leadingDecodedTicks)
      ) {
        this.candidate = { ticks: this.candidateTicks, packets: this.drops };
      }
    }
    this.eligible = false;
    this.drops = 0;
    this.candidateTicks = 0;
    this.longestIntervalTicks = 0;
    this.previous = timing;
    this.previousDecodedTicks = validDuration ? durationTicks : undefined;
  }

  private settleCandidate(timing?: VoicePacketTiming) {
    const candidate = this.candidate;
    this.candidate = undefined;
    // One more in-order arrival rejects immediate late recovery without buffering packets.
    if (
      !candidate ||
      !this.previous ||
      !timing ||
      !follows(this.previous, timing)
    )
      return;
    this.summary.rtpEstimateMs += candidate.ticks / RTP_TICKS_PER_MS;
    this.summary.rtpEstimatedPackets += candidate.packets;
  }

  private addInterval(timing?: VoicePacketTiming) {
    if (
      !this.eligible ||
      !this.previous ||
      !timing ||
      !follows(this.previous, timing) ||
      timing.marker
    ) {
      this.eligible = false;
      return;
    }
    const ticks = ticksBetween(this.previous, timing);
    if (
      ticks === 0 ||
      ticks > OPUS_MAX_PACKET_MS * RTP_TICKS_PER_MS ||
      ticks % OPUS_FRAME_TICKS !== 0
    ) {
      this.eligible = false;
      return;
    }
    this.candidateTicks += ticks;
    this.longestIntervalTicks = Math.max(this.longestIntervalTicks, ticks);
  }
}

type DaveDropKind = "pendingPackets" | "decryptFailedPackets";
type DaveReceiveSummary = DaveLossTimingSummary &
  Record<DaveDropKind, number> & {
    firstDropAgeMs?: number;
    lastDropAgeMs?: number;
    lastLoggedReset?: object;
  };

const daveReceiveLoss = new WeakMap<MeetingData, DaveReceiveSummary>();

function getDaveReceiveSummary(meeting: MeetingData): DaveReceiveSummary {
  const existing = daveReceiveLoss.get(meeting);
  if (existing) return existing;
  const summary: DaveReceiveSummary = {
    pendingPackets: 0,
    decryptFailedPackets: 0,
    adjacentDecodedPacketDurationCounts: {},
    rtpEstimateMs: 0,
    rtpEstimatedPackets: 0,
  };
  daveReceiveLoss.set(meeting, summary);
  return summary;
}

export function startDaveReceiveTiming(meeting: MeetingData) {
  return new DaveLossTiming(getDaveReceiveSummary(meeting));
}

export function recordDaveDrop(
  meeting: MeetingData,
  kind: DaveDropKind,
  diagnostics?: object,
  reset?: object,
) {
  const loss = getDaveReceiveSummary(meeting);
  const ageMs = Math.max(0, Date.now() - meeting.startTime.getTime());
  loss[kind]++;
  loss.firstDropAgeMs ??= ageMs;
  loss.lastDropAgeMs = ageMs;
  meeting.audioData.daveLossUpperBoundMs =
    (meeting.audioData.daveLossUpperBoundMs ?? 0) + OPUS_MAX_PACKET_MS;

  if (!diagnostics || !reset || loss.lastLoggedReset === reset) return;
  loss.lastLoggedReset = reset;
  console.warn(
    "DAVE pending input " +
      JSON.stringify({
        meetingId: meeting.meetingId,
        meetingAgeMs: ageMs,
        ...diagnostics,
      }),
  );
}

export function logDaveReceiveSummary(meeting: MeetingData) {
  const loss = daveReceiveLoss.get(meeting);
  if (!loss) return;
  daveReceiveLoss.delete(meeting);
  const audioUpperBoundMs = meeting.audioData.daveLossUpperBoundMs ?? 0;
  const {
    pendingPackets,
    decryptFailedPackets,
    adjacentDecodedPacketDurationCounts,
    rtpEstimateMs,
    rtpEstimatedPackets,
    firstDropAgeMs,
    lastDropAgeMs,
  } = loss;
  const message =
    "DAVE receive loss summary " +
    JSON.stringify({
      meetingId: meeting.meetingId,
      pendingPackets,
      decryptFailedPackets,
      audioUpperBoundMs,
      adjacentDecodedPacketDurationCounts,
      // Decoder backpressure can leave a burst unmeasured. Read the estimate with its coverage.
      rtpEstimateMs,
      rtpEstimatedPackets,
      rtpUnknownPackets:
        pendingPackets + decryptFailedPackets - rtpEstimatedPackets,
      captureWallMs: meeting.captureStartedAt
        ? Math.max(0, Date.now() - meeting.captureStartedAt.getTime())
        : null,
      belowWarningThreshold: audioUpperBoundMs <= AUDIO_LOSS_WARNING_MS,
      firstDropAgeMs,
      lastDropAgeMs,
    });
  if (pendingPackets + decryptFailedPackets > 0) console.warn(message);
  else console.info(message);
}
