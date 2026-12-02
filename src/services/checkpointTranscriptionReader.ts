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

type MergedTranscript = {
  latest?: CompletedTranscriptionCheckpoint;
  entries: CompletedTranscriptionCheckpoint["entries"];
  omitted: TranscriptCorrespondence[];
  rejections?: Map<string, SpeechRejection>;
  processing?: CompletedTranscriptionCheckpoint["processing"];
  rejectionEvidenceIncomplete?: boolean;
  hasDelta: boolean;
};

function applyTranscript(
  merged: MergedTranscript,
  transcript: CompletedTranscriptionCheckpoint,
  isDelta: boolean,
): void {
  merged.latest = transcript;
  merged.hasDelta ||= isDelta;
  for (const entry of transcript.entries) merged.entries.push(entry);
  if (transcript.omitted) merged.omitted.push(transcript.omitted);
  merged.processing = transcript.processing ?? merged.processing;
  if (transcript.speechRejections) {
    merged.rejections ??= new Map();
    for (const receipt of transcript.speechRejections)
      merged.rejections.set(receipt.id, receipt);
  }
  if (transcript.speechRejectionEvidenceIncomplete !== undefined) {
    merged.rejectionEvidenceIncomplete =
      merged.rejectionEvidenceIncomplete ||
      transcript.speechRejectionEvidenceIncomplete;
  }
}

function buildTranscript(
  merged: MergedTranscript,
): CompletedTranscriptionCheckpoint | undefined {
  const { latest, entries, omitted, processing, rejections } = merged;
  if (!latest) return undefined;
  if (merged.hasDelta) entries.sort((a, b) => a.timestamp - b.timestamp);
  return {
    ...latest,
    entries,
    processing,
    omitted: omitted.length < 2 ? omitted[0] : combineCorrespondence(omitted),
    speechRejections: rejections ? [...rejections.values()] : undefined,
    speechRejectionEvidenceIncomplete: merged.rejectionEvidenceIncomplete,
  };
}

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
  const merged: MergedTranscript = {
    entries: [],
    omitted: [],
    hasDelta: false,
  };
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
      applyTranscript(merged, transcript, kind === "transcription_delta");
    }
  }
  return buildTranscript(merged);
}
