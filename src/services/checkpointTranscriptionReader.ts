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

const TRANSCRIPT_READ_CONCURRENCY = 16;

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
  let hasDelta = false;
  const boundTranscription = completedTranscriptionSchema.refine(
    (transcript) => isDeepStrictEqual(transcript.capture, capture),
    "Saved transcription capture differs from manifest",
  );
  for (
    let offset = start;
    offset < ordered.length;
    offset += TRANSCRIPT_READ_CONCURRENCY
  ) {
    const batch = ordered.slice(offset, offset + TRANSCRIPT_READ_CONCURRENCY);
    // Apply in publication order after all reads in this batch have settled.
    const results = await Promise.allSettled(
      batch.map(async ({ kind, object }) => {
        const bytes = await read(object);
        return {
          kind,
          transcript: bytes
            ? boundTranscription.parse(
                JSON.parse(Buffer.from(bytes).toString("utf8")),
              )
            : undefined,
        };
      }),
    );
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      const { kind, transcript } = result.value;
      if (!transcript) continue;
      latest = transcript;
      if (kind === "transcription_delta") hasDelta = true;
      for (const entry of transcript.entries) entries.push(entry);
      if (transcript.omitted) omitted.push(transcript.omitted);
      processing = transcript.processing ?? processing;
      if (transcript.speechRejections) {
        hasRejectionEvidence = true;
        for (const receipt of transcript.speechRejections)
          rejections.set(receipt.id, receipt);
      }
      if (transcript.speechRejectionEvidenceIncomplete !== undefined) {
        rejectionEvidenceIncomplete =
          rejectionEvidenceIncomplete ||
          transcript.speechRejectionEvidenceIncomplete;
      }
    }
  }
  if (!latest) return undefined;
  return {
    ...latest,
    entries: hasDelta
      ? entries.sort((a, b) => a.timestamp - b.timestamp)
      : entries,
    processing,
    omitted: omitted.length < 2 ? omitted[0] : combineCorrespondence(omitted),
    speechRejections: hasRejectionEvidence
      ? [...rejections.values()]
      : undefined,
    speechRejectionEvidenceIncomplete: rejectionEvidenceIncomplete,
  };
}
