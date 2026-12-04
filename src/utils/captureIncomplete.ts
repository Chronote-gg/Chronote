import type { AudioData } from "../types/audio";
import type { MeetingHistory } from "../types/db";
import type { MeetingData } from "../types/meeting-data";

export const AUDIO_LOSS_WARNING_MS = 2_000;

export function hasMaterialAudioLoss(
  loss: MeetingHistory["audioLoss"],
): boolean {
  return (
    loss?.unmeasuredCaptureLoss === true ||
    Boolean(loss?.missingOtherCheckpointArtifacts) ||
    (loss?.daveUpperBoundMs ?? 0) + (loss?.missingCheckpointAudioMs ?? 0) >
      AUDIO_LOSS_WARNING_MS
  );
}

export function captureLossDiagnostics(
  audio:
    Pick<AudioData, "captureIncomplete" | "daveLossUpperBoundMs"> | undefined,
): MeetingHistory["audioLoss"] {
  if (!audio?.captureIncomplete && !audio?.daveLossUpperBoundMs)
    return undefined;
  return {
    ...(audio.captureIncomplete ? { unmeasuredCaptureLoss: true } : {}),
    ...(audio.daveLossUpperBoundMs
      ? { daveUpperBoundMs: audio.daveLossUpperBoundMs }
      : {}),
  };
}

export const CAPTURE_INCOMPLETE_LOG = "Meeting capture marked incomplete";

/** Flags lost capture audio, logging the reason the first time the flag is set. */
export function markCaptureIncomplete(
  meeting: Pick<MeetingData, "meetingId" | "audioData">,
  reason: string,
): void {
  if (meeting.audioData.captureIncomplete) return;
  meeting.audioData.captureIncomplete = true;
  console.warn(CAPTURE_INCOMPLETE_LOG, {
    meetingId: meeting.meetingId,
    reason,
  });
}
