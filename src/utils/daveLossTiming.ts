import { NetworkingStatusCode, type VoiceReceiver } from "@discordjs/voice";
import type { MeetingData } from "../types/meeting-data";
import { AUDIO_LOSS_WARNING_MS } from "./captureIncomplete";
import { finishVoiceOpening } from "./voiceOpening";

// The payload is unreadable after a failed decrypt. Use the RFC 7587 Opus maximum.
const OPUS_MAX_PACKET_MS = 120;

export type VoiceReceiverDiagnostics = NonNullable<
  ReturnType<VoiceReceiver["packetDiagnostics"]["get"]>
>;
export type VoicePacketTiming = NonNullable<VoiceReceiverDiagnostics["rtp"]>;

type RtpUnestimatedReason =
  | "missingRtp"
  | "missingLeadingDecode"
  | "missingTrailingDecode"
  | "missingConfirmation"
  | "streamChanged"
  | "sequenceDiscontinuity"
  | "arrivalDiscontinuity"
  | "talkspurtMarker"
  | "timestampCadence";

export type DaveLossTimingSummary = {
  adjacentDecodedPacketDurationCounts: Record<number, number>;
  rtpEstimateMs: number;
  rtpEstimatedPackets: number;
  rtpUnestimatedPacketCounts: Partial<Record<RtpUnestimatedReason, number>>;
};

export const RTP_TICKS_PER_MS = 48;
export const MAX_NEIGHBOR_AGE_MS = 1000;
const MAX_CAPTURE_JITTER_MS = 60;
const OPUS_FRAME_TICKS = 120;

function adjacencyIssue(
  previous?: VoicePacketTiming,
  next?: VoicePacketTiming,
) {
  if (!previous || !next) return "missingRtp";
  if (previous.ssrc !== next.ssrc) return "streamChanged";
  if (((previous.sequence + 1) & 0xffff) !== next.sequence)
    return "sequenceDiscontinuity";
  const age = next.receivedAtMs - previous.receivedAtMs;
  if (!(age >= 0 && age <= MAX_NEIGHBOR_AGE_MS)) return "arrivalDiscontinuity";
}

function ticksBetween(previous: VoicePacketTiming, next: VoicePacketTiming) {
  return (next.timestamp - previous.timestamp) >>> 0;
}

function validOpusDuration(ticks?: number): ticks is number {
  return (
    ticks !== undefined &&
    ticks > 0 &&
    ticks <= OPUS_MAX_PACKET_MS * RTP_TICKS_PER_MS &&
    ticks % OPUS_FRAME_TICKS === 0
  );
}

export function decodedRtpStep(
  previous: VoicePacketTiming,
  previousDecodedTicks: number,
  next: VoicePacketTiming,
): "adjacent" | "delayed" | "unrelated" {
  if (
    next.marker ||
    adjacencyIssue(previous, next) ||
    !validOpusDuration(previousDecodedTicks) ||
    ticksBetween(previous, next) !== previousDecodedTicks
  )
    return "unrelated";
  return next.receivedAtMs - previous.receivedAtMs <=
    previousDecodedTicks / RTP_TICKS_PER_MS + MAX_CAPTURE_JITTER_MS
    ? "adjacent"
    : "delayed";
}

export class DaveLossTiming {
  private previous?: VoicePacketTiming;
  private previousDecodedTicks?: number;
  private drops = 0;
  // Count the whole burst against its first observed rejection.
  private rejection?: RtpUnestimatedReason;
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
      this.rejection = this.startBurst(timing);
    } else {
      this.addInterval(timing);
    }
    this.drops++;
    this.previous = timing;
    this.previousDecodedTicks = undefined;
  }

  decoded(timing?: VoicePacketTiming, durationTicks?: number) {
    this.settleCandidate(timing);
    const decodedTicks = validOpusDuration(durationTicks)
      ? durationTicks
      : undefined;
    if (this.drops > 0) this.finishBurst(timing, decodedTicks);
    this.previous = timing;
    this.previousDecodedTicks = decodedTicks;
  }

  close() {
    if (this.drops > 0) this.finishBurst();
    if (this.candidate) {
      this.reject(this.candidate.packets, "missingConfirmation");
      this.candidate = undefined;
    }
  }

  private reject(packets: number, reason: RtpUnestimatedReason) {
    const counts = this.summary.rtpUnestimatedPacketCounts;
    counts[reason] = (counts[reason] ?? 0) + packets;
  }

  private startBurst(
    timing?: VoicePacketTiming,
  ): RtpUnestimatedReason | undefined {
    const decodedTicks = this.previousDecodedTicks;
    this.leadingDecodedTicks = decodedTicks ?? 0;
    if (!timing) return "missingRtp";
    const previous = this.previous;
    if (decodedTicks === undefined) return "missingLeadingDecode";
    const issue = adjacencyIssue(previous, timing);
    if (issue || !previous) return issue ?? "missingRtp";
    this.sample(decodedTicks);
    if (timing.marker) return "talkspurtMarker";
    if (ticksBetween(previous, timing) !== decodedTicks)
      return "timestampCadence";
  }

  private finishBurst(timing?: VoicePacketTiming, decodedTicks?: number) {
    if (decodedTicks === undefined) {
      this.rejection ??= "missingTrailingDecode";
    } else {
      if (!adjacencyIssue(this.previous, timing)) this.sample(decodedTicks);
      this.addInterval(timing);
      // Longer intervals may be silence suppression.
      if (
        this.longestIntervalTicks >
        Math.max(decodedTicks, this.leadingDecodedTicks)
      )
        this.rejection ??= "timestampCadence";
    }
    if (this.rejection) this.reject(this.drops, this.rejection);
    else this.candidate = { ticks: this.candidateTicks, packets: this.drops };
    this.rejection = undefined;
    this.drops = 0;
    this.candidateTicks = 0;
    this.longestIntervalTicks = 0;
  }

  private settleCandidate(timing?: VoicePacketTiming) {
    const candidate = this.candidate;
    this.candidate = undefined;
    // One more in-order arrival rejects immediate late recovery without buffering packets.
    if (!candidate) return;
    const issue = adjacencyIssue(this.previous, timing);
    if (issue) {
      this.reject(candidate.packets, issue);
      return;
    }
    this.summary.rtpEstimateMs += candidate.ticks / RTP_TICKS_PER_MS;
    this.summary.rtpEstimatedPackets += candidate.packets;
  }

  private addInterval(timing?: VoicePacketTiming) {
    if (this.rejection) return;
    const previous = this.previous;
    const issue = adjacencyIssue(previous, timing);
    if (issue || !previous || !timing) {
      this.rejection = issue ?? "missingRtp";
      return;
    }
    if (timing.marker) {
      this.rejection = "talkspurtMarker";
      return;
    }
    const ticks = ticksBetween(previous, timing);
    if (!validOpusDuration(ticks)) {
      this.rejection = "timestampCadence";
      return;
    }
    this.candidateTicks += ticks;
    this.longestIntervalTicks = Math.max(this.longestIntervalTicks, ticks);
  }
}

type DaveDropKind = "pendingPackets" | "decryptFailedPackets";
export type RtpDiscardKind =
  "rtpNonMediaPackets" | "rtpShortDatagrams" | "rtpInvalidLengthPackets";
type DaveDecryptFailure =
  "noDecryptor" | "passthroughDisabled" | "cryptorRejected" | "other";
export type DaveDecryptDropDiagnostics = Pick<
  VoiceReceiverDiagnostics,
  "networkingCode"
> & { daveDecryptReset?: boolean };

function emptyReceiverRecovery() {
  return {
    decryptDropsByPhase: { ready: 0, resuming: 0, other: 0 },
    decryptTriggeredResets: 0,
    pendingAfterDecryptReset: 0,
    authenticatedReadyStreakBreaks: 0,
  };
}

type DaveReceiveSummary = DaveLossTimingSummary &
  Record<DaveDropKind | RtpDiscardKind, number> & {
    decryptFailureCounts: Partial<Record<DaveDecryptFailure, number>>;
    receiverRecovery: ReturnType<typeof emptyReceiverRecovery>;
    firstDropAgeMs?: number;
    lastDropAgeMs?: number;
    lastLoggedReset?: object;
  };

const daveReceiveLoss = new WeakMap<MeetingData, DaveReceiveSummary>();

function getDaveReceiveSummary(meeting: MeetingData): DaveReceiveSummary {
  const existing = daveReceiveLoss.get(meeting);
  if (existing) return existing;
  const summary: DaveReceiveSummary = {
    rtpNonMediaPackets: 0,
    rtpShortDatagrams: 0,
    rtpInvalidLengthPackets: 0,
    pendingPackets: 0,
    decryptFailedPackets: 0,
    decryptFailureCounts: {},
    receiverRecovery: emptyReceiverRecovery(),
    adjacentDecodedPacketDurationCounts: {},
    rtpEstimateMs: 0,
    rtpEstimatedPackets: 0,
    rtpUnestimatedPacketCounts: {},
  };
  daveReceiveLoss.set(meeting, summary);
  return summary;
}

export function startDaveReceiveTiming(meeting: MeetingData) {
  return new DaveLossTiming(getDaveReceiveSummary(meeting));
}

function decryptFailureCategory(failure: unknown): DaveDecryptFailure {
  switch (failure) {
    case "noDecryptor":
    case "passthroughDisabled":
    case "cryptorRejected":
      return failure;
    default:
      return "other";
  }
}

export function recordRtpDiscard(meeting: MeetingData, kind: RtpDiscardKind) {
  getDaveReceiveSummary(meeting)[kind]++;
}

export function recordDaveDecryptFailure(
  meeting: MeetingData,
  failure: unknown,
  diagnostics?: DaveDecryptDropDiagnostics,
) {
  const { decryptFailureCounts: counts, receiverRecovery } =
    getDaveReceiveSummary(meeting);
  const phase = receiverPhase(diagnostics?.networkingCode);
  receiverRecovery.decryptDropsByPhase[phase]++;
  if (diagnostics?.daveDecryptReset) receiverRecovery.decryptTriggeredResets++;
  const category = decryptFailureCategory(failure);
  counts[category] = (counts[category] ?? 0) + 1;
  recordDaveDrop(meeting, "decryptFailedPackets");
}

function receiverPhase(code?: number | null) {
  switch (code) {
    case NetworkingStatusCode.Ready:
      return "ready";
    case NetworkingStatusCode.Resuming:
      return "resuming";
    default:
      return "other";
  }
}

export function recordDaveAuthenticatedReadyStreakBreak(meeting: MeetingData) {
  getDaveReceiveSummary(meeting).receiverRecovery
    .authenticatedReadyStreakBreaks++;
}

export function recordDaveDrop(
  meeting: MeetingData,
  kind: DaveDropKind,
  diagnostics?: Partial<Pick<VoiceReceiverDiagnostics, "daveResetReason">>,
  reset?: object,
) {
  const loss = getDaveReceiveSummary(meeting);
  const ageMs = Math.max(0, Date.now() - meeting.startTime.getTime());
  loss[kind]++;
  if (
    kind === "pendingPackets" &&
    diagnostics?.daveResetReason === "decrypt-failures"
  )
    loss.receiverRecovery.pendingAfterDecryptReset++;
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
    decryptFailureCounts,
    receiverRecovery,
    adjacentDecodedPacketDurationCounts,
    rtpEstimateMs,
    rtpEstimatedPackets,
    rtpUnestimatedPacketCounts,
    firstDropAgeMs,
    lastDropAgeMs,
  } = loss;
  const message =
    "DAVE receive loss summary " +
    JSON.stringify({
      meetingId: meeting.meetingId,
      voiceOpening: finishVoiceOpening(meeting),
      checkpointRtpTiming: meeting.recordingCapture?.rtpGapTiming,
      rtpNonMediaPackets: loss.rtpNonMediaPackets,
      rtpShortDatagrams: loss.rtpShortDatagrams,
      rtpInvalidLengthPackets: loss.rtpInvalidLengthPackets,
      pendingPackets,
      decryptFailedPackets,
      audioUpperBoundMs,
      adjacentDecodedPacketDurationCounts,
      // Decoder backpressure can leave a burst unmeasured. Read the estimate with its coverage.
      rtpEstimateMs,
      rtpEstimatedPackets,
      rtpUnknownPackets:
        pendingPackets + decryptFailedPackets - rtpEstimatedPackets,
      rtpUnestimatedPacketCounts,
      decryptFailureCounts,
      receiverRecovery,
      captureWallMs: meeting.captureStartedAt
        ? Math.max(0, Date.now() - meeting.captureStartedAt.getTime())
        : null,
      belowWarningThreshold: audioUpperBoundMs <= AUDIO_LOSS_WARNING_MS,
      firstDropAgeMs,
      lastDropAgeMs,
    });
  if (
    pendingPackets + decryptFailedPackets > 0 ||
    loss.rtpInvalidLengthPackets > 0 ||
    loss.rtpShortDatagrams > 0
  )
    console.warn(message);
  else console.info(message);
}
