import { isDeepStrictEqual } from "node:util";
import {
  completedTranscriptionSchema,
  type CompletedTranscriptionCheckpoint,
} from "../types/recordingContent";
import type {
  CheckpointArtifact,
  CheckpointObject,
  RecordingCaptureProvenance,
} from "../types/recordingCheckpoint";
import type { SpeechRejection } from "../types/speechRejection";
import type { TranscriptCorrespondence } from "../types/transcriptCorrespondence";
import { combineCorrespondence } from "../utils/transcriptCorrespondence";

export async function readCheckpointTranscription(
  artifacts: readonly CheckpointArtifact[],
  capture: RecordingCaptureProvenance,
  read: (object: CheckpointObject) => Promise<Uint8Array | undefined>,
): Promise<CompletedTranscriptionCheckpoint | undefined> {
  const ordered = artifacts
    .filter(
      ({ kind }) => kind === "transcription" || kind === "transcription_delta",
    )
    .sort((a, b) => a.sequence - b.sequence);
  // A cumulative snapshot already covers every earlier transcript artifact.
  const start = Math.max(
    0,
    ordered.findLastIndex(({ kind }) => kind === "transcription"),
  );
  const entries: CompletedTranscriptionCheckpoint["entries"] = [];
  const omitted: TranscriptCorrespondence[] = [];
  const rejections = new Map<string, SpeechRejection>();
  let latest: CompletedTranscriptionCheckpoint | undefined;
  let processing: CompletedTranscriptionCheckpoint["processing"];
  let rejectionEvidenceIncomplete: boolean | undefined;
  let hasRejectionEvidence = false;
  for (const { object } of ordered.slice(start)) {
    const bytes = await read(object);
    if (!bytes) continue;
    const transcript = completedTranscriptionSchema.parse(
      JSON.parse(Buffer.from(bytes).toString("utf8")),
    );
    if (!isDeepStrictEqual(transcript.capture, capture))
      throw new Error("Saved transcription capture differs from manifest");
    latest = transcript;
    for (const entry of transcript.entries) entries.push(entry);
    if (transcript.omitted) omitted.push(transcript.omitted);
    processing = transcript.processing ?? processing;
    if (transcript.speechRejections) {
      hasRejectionEvidence = true;
      for (const receipt of transcript.speechRejections)
        rejections.set(receipt.id, receipt);
    }
    rejectionEvidenceIncomplete =
      rejectionEvidenceIncomplete ||
      transcript.speechRejectionEvidenceIncomplete;
  }
  if (!latest) return undefined;
  return {
    ...latest,
    entries,
    processing,
    omitted: omitted.length ? combineCorrespondence(omitted) : undefined,
    speechRejections: hasRejectionEvidence
      ? [...rejections.values()]
      : undefined,
    speechRejectionEvidenceIncomplete: rejectionEvidenceIncomplete,
  };
}
