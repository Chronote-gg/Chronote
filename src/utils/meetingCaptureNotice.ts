import type { MeetingHistory } from "../types/db";
import { MEETING_STATUS } from "../types/meetingLifecycle";
import type {
  CaptureCoverage,
  CaptureCoverageSummary,
  RecoveryDisposition,
} from "../types/recordingCheckpoint";
import { captureCoverageSummarySchema } from "../types/recordingCheckpoint";
import { PARTIAL_TRANSCRIPT_NOTICE } from "./meetingProcessing";

export type CaptureNoticeInput = Pick<
  MeetingHistory,
  "capture" | "captureCoverage" | "processing" | "status" | "notes"
>;
export type PublicRecoveryState =
  | Pick<
      Extract<RecoveryDisposition, { disposition: "done" }>,
      "disposition" | "stage" | "outcome"
    >
  | Pick<
      Exclude<RecoveryDisposition, { disposition: "done" }>,
      "disposition" | "stage"
    >;
export type MeetingCapturePresentation = CaptureNoticeInput & {
  captureNotice?: string;
  recovery?: PublicRecoveryState;
  recoveryNotice?: string;
};

function projectCaptureCoverage(
  coverage: CaptureCoverageSummary,
): CaptureCoverageSummary {
  if (coverage.kind !== "verified") return { kind: "unknown" };
  return {
    kind: "verified",
    savedDurationMs: coverage.savedDurationMs,
    lastConfirmedCaptureAt: coverage.lastConfirmedCaptureAt,
    ...(coverage.stoppedAt ? { stoppedAt: coverage.stoppedAt } : {}),
  };
}

export function summarizeCaptureCoverage(
  coverage: CaptureCoverage,
): CaptureCoverageSummary {
  return captureCoverageSummarySchema.parse(projectCaptureCoverage(coverage));
}

export function resolveCaptureStatus(
  input: CaptureNoticeInput & {
    recovery?: PublicRecoveryState | RecoveryDisposition;
  },
) {
  if (input.capture?.kind === "interrupted") return MEETING_STATUS.INTERRUPTED;
  const status = input.status ?? MEETING_STATUS.COMPLETE;
  if (
    status !== MEETING_STATUS.IN_PROGRESS &&
    status !== MEETING_STATUS.PROCESSING
  )
    return status;

  switch (input.recovery?.disposition) {
    case "done":
      return input.recovery.outcome === "completed"
        ? MEETING_STATUS.COMPLETE
        : MEETING_STATUS.INTERRUPTED;
    case "failed":
    case "needs_reconciliation":
      return MEETING_STATUS.INTERRUPTED;
    default:
      return status;
  }
}

function formatTranscriptionNotice(input: CaptureNoticeInput) {
  const transcription = input.processing?.transcription;
  if (transcription === "partial") return PARTIAL_TRANSCRIPT_NOTICE;
  if (transcription === "failed") {
    return input.notes?.trim()
      ? PARTIAL_TRANSCRIPT_NOTICE
      : "Audio could not be transcribed, so no notes were generated.";
  }
}

export function formatMeetingCaptureNotice(
  input: CaptureNoticeInput,
): string | undefined {
  const interrupted =
    input.capture?.kind === "interrupted" ||
    input.status === MEETING_STATUS.INTERRUPTED;
  if (!interrupted) return formatTranscriptionNotice(input);
  const coverage = input.captureCoverage;
  const saved =
    coverage?.kind === "verified"
      ? `Confirmed saved audio: ${coverage.savedDurationMs / 1000} seconds. Saved audio may contain gaps.`
      : "Saved recording coverage is unknown.";
  const end =
    input.capture?.kind === "interrupted" && input.capture.endedAt
      ? ""
      : " The exact recording end time is unknown.";
  const missing =
    input.processing?.transcription === "partial" ||
    input.processing?.transcription === "failed"
      ? ` ${PARTIAL_TRANSCRIPT_NOTICE}`
      : "";
  return `Partial notes: recording was interrupted. These notes cover only the saved recording. ${saved}${end}${missing}`;
}

export function formatRecoveryNotice(
  recovery?: RecoveryDisposition | PublicRecoveryState,
) {
  switch (recovery?.disposition) {
    case "pending":
    case "claimed":
      return "Recovering saved recording.";
    case "failed":
      return "Recovery could not finish. Available content may be incomplete.";
    case "needs_reconciliation":
      return "Recovery needs review. Processing or delivery could not be confirmed.";
    case "done":
      return recovery.outcome === "disabled"
        ? "Recovery finished with the original transcription and notes settings."
        : recovery.outcome === "no_usable_speech"
          ? "No usable saved speech was found."
          : recovery.outcome === "no_verified_checkpoint"
            ? "No verified saved recording is available."
            : "Saved recording recovery finished.";
    default:
      return undefined;
  }
}

function projectCapture(
  capture: CaptureNoticeInput["capture"],
): CaptureNoticeInput["capture"] {
  if (!capture) return undefined;
  switch (capture.kind) {
    case "complete":
      return {
        kind: "complete",
        startedAt: capture.startedAt,
        endedAt: capture.endedAt,
      };
    case "interrupted":
      return {
        kind: "interrupted",
        startedAt: capture.startedAt,
        endedAt: capture.endedAt,
        detectedAt: capture.detectedAt,
      };
    case "capturing":
      return { kind: "capturing", startedAt: capture.startedAt };
    default:
      return { kind: capture.kind };
  }
}

/** Only scalar presentation data leaves the protected history record. */
export function projectMeetingCapture(
  input: CaptureNoticeInput & Pick<MeetingHistory, "recovery">,
): MeetingCapturePresentation {
  const recovery: PublicRecoveryState | undefined =
    input.recovery?.disposition === "done"
      ? {
          disposition: "done",
          stage: input.recovery.stage,
          outcome: input.recovery.outcome,
        }
      : input.recovery
        ? {
            disposition: input.recovery.disposition,
            stage: input.recovery.stage,
          }
        : undefined;
  return {
    capture: projectCapture(input.capture),
    captureCoverage: input.captureCoverage
      ? projectCaptureCoverage(input.captureCoverage)
      : undefined,
    captureNotice: formatMeetingCaptureNotice(input),
    recovery,
    recoveryNotice: formatRecoveryNotice(input.recovery),
  };
}

export function withMeetingCaptureNotice(
  text: string,
  input: CaptureNoticeInput,
) {
  const notice = formatMeetingCaptureNotice(input);
  return notice ? `${notice}\n\n${text}` : text;
}
