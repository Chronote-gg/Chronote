import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  PersonalMediaUploadJobRecord,
  PersonalRecordingSourceRecord,
  PersonalRecordingSegmentRecord,
} from "../types/db";
import type { TranscriptSegment } from "../types/transcript";
import { personalMediaClaimForJob } from "../db";
import {
  downloadObjectToFile,
  fetchJsonFromS3,
  uploadObjectToS3,
} from "./storageService";
import {
  concatAudioFiles,
  probeMediaDurationSeconds,
  runFfmpeg,
} from "./personalUploadAudio";
import { diarizeRecordingSourceIfEnabled } from "./personalRecordingDiarizedSource";
import {
  acceptsPartialTranscription,
  assertPersonalProcessingActive,
  personalArtifactPrefix,
  personalUploadSignal,
} from "./personalUploadAttempt";
import {
  downloadAndNormalizeMedia,
  normalizeTranscriptionText,
  transcribeNormalizedAudio,
} from "./personalUploadTranscription";
import {
  listPersonalRecordingUploadSegments,
  markPersonalRecordingUploadSegmentFailed,
  markPersonalRecordingUploadSegmentProcessed,
  markPersonalRecordingUploadSegmentProcessing,
  updateClaimedPersonalMediaUploadJobProgress,
} from "./personalMediaUploadService";

export type ProcessedPersonalRecordingSource = {
  audioPath: string;
  durationSeconds: number;
  failedChunks: number;
  segments: TranscriptSegment[];
};

type PersonalRecordingSegmentTranscriptArtifact = {
  generatedAt: string;
  uploadId: string;
  segmentKey: string;
  sourceId: string;
  sequence: number;
  segment: TranscriptSegment;
  text: string;
};

const buildRecordingSegmentTranscriptKey = (
  job: PersonalMediaUploadJobRecord,
  segment: PersonalRecordingSegmentRecord,
) =>
  `${personalArtifactPrefix(job)}segments/${segment.sourceId}-${String(
    segment.sequence,
  ).padStart(6, "0")}.transcript.json`;

const buildRecordingSegmentTranscriptArtifact = (
  job: PersonalMediaUploadJobRecord,
  segment: PersonalRecordingSegmentRecord,
  transcriptSegment: TranscriptSegment,
): PersonalRecordingSegmentTranscriptArtifact => ({
  generatedAt: new Date().toISOString(),
  uploadId: job.uploadId,
  segmentKey: segment.segmentKey,
  sourceId: segment.sourceId,
  sequence: segment.sequence,
  segment: transcriptSegment,
  text: transcriptSegment.text ?? "",
});

const loadProcessedRecordingSegmentTranscript = async (
  segment: PersonalRecordingSegmentRecord,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  if (segment.status !== "processed" || !segment.transcriptS3Key) {
    return undefined;
  }
  const artifact =
    await fetchJsonFromS3<PersonalRecordingSegmentTranscriptArtifact>(
      segment.transcriptS3Key,
      signal,
    );
  signal?.throwIfAborted();
  return artifact?.segment
    ? {
        ...artifact.segment,
        text: normalizeTranscriptionText(artifact.segment.text ?? ""),
      }
    : undefined;
};

const downloadAndNormalizeRecordingSource = async (
  source: PersonalRecordingSourceRecord,
  workDir: string,
  signal?: AbortSignal,
) => {
  if (!source.sourceS3Key) {
    throw new Error("Desktop recording source is missing an S3 object key.");
  }
  const sourceDir = path.join(workDir, source.sourceId);
  await fs.mkdir(sourceDir, { recursive: true });
  return downloadAndNormalizeMedia(source.sourceS3Key, sourceDir, signal);
};

const downloadAndNormalizeRecordingSegment = async (
  segment: PersonalRecordingSegmentRecord,
  sourceDir: string,
  signal?: AbortSignal,
) => {
  const segmentDir = path.join(
    sourceDir,
    `segment-${String(segment.sequence).padStart(6, "0")}`,
  );
  await fs.mkdir(segmentDir, { recursive: true });
  const sourcePath = path.join(segmentDir, "source");
  const audioPath = path.join(segmentDir, "audio.mp3");
  const downloaded = await downloadObjectToFile(
    segment.sourceS3Key,
    sourcePath,
    signal,
  );
  signal?.throwIfAborted();
  if (!downloaded) {
    throw new Error("Uploaded recording segment could not be downloaded.");
  }
  await runFfmpeg(sourcePath, audioPath, signal);
  return {
    audioPath,
    sourcePath,
    durationSeconds: Math.round(segment.durationMillis / 1000),
  };
};

const buildRecordingSegment = (input: {
  job: PersonalMediaUploadJobRecord;
  source: PersonalRecordingSourceRecord;
  transcript: string;
  startedAt?: string;
}): TranscriptSegment => ({
  userId:
    input.source.kind === "owner_mic"
      ? input.job.ownerUserId
      : `system:${input.job.uploadId}`,
  username: input.source.label,
  displayName: input.source.label,
  startedAt: input.startedAt ?? input.job.createdAt,
  text: input.transcript,
  source: "desktop_recording",
});

export const summarizeRecordingSegmentProgress = (
  segments: PersonalRecordingSegmentRecord[],
) => ({
  segmentCount: segments.length,
  uploadedSegmentCount: segments.filter((segment) =>
    ["uploaded", "submitted", "processing", "processed", "failed"].includes(
      segment.status,
    ),
  ).length,
  processedSegmentCount: segments.filter(
    (segment) => segment.status === "processed",
  ).length,
});

const updatePersonalRecordingProcessingProgress = async (
  job: PersonalMediaUploadJobRecord,
  instanceId: string,
) => {
  const segments = await listPersonalRecordingUploadSegments(job.uploadId);
  assertPersonalProcessingActive(job);
  Object.assign(job, summarizeRecordingSegmentProgress(segments));
  const updated = await updateClaimedPersonalMediaUploadJobProgress({
    ...personalMediaClaimForJob(job, instanceId),
    ...summarizeRecordingSegmentProgress(segments),
    updatedAt: new Date().toISOString(),
  });
  if (!updated) throw new Error("Personal processing claim lost");
  return segments;
};

export const processPersonalRecordingSource = async (
  job: PersonalMediaUploadJobRecord,
  source: PersonalRecordingSourceRecord,
  workDir: string,
): Promise<ProcessedPersonalRecordingSource> => {
  const { audioPath, durationSeconds } =
    await downloadAndNormalizeRecordingSource(
      source,
      workDir,
      personalUploadSignal(job),
    );
  const transcription = await transcribeNormalizedAudio(
    job,
    audioPath,
    path.dirname(audioPath),
  );
  return {
    audioPath,
    durationSeconds,
    failedChunks: transcription.failedChunks,
    segments: [
      buildRecordingSegment({ job, source, transcript: transcription.text }),
    ],
  };
};

const processPersonalRecordingSegment = async (
  job: PersonalMediaUploadJobRecord,
  source: PersonalRecordingSourceRecord,
  segment: PersonalRecordingSegmentRecord,
  sourceDir: string,
  instanceId: string,
) => {
  const { audioPath, durationSeconds } =
    await downloadAndNormalizeRecordingSegment(
      segment,
      sourceDir,
      personalUploadSignal(job),
    );
  const cachedTranscript = await loadProcessedRecordingSegmentTranscript(
    segment,
    personalUploadSignal(job),
  );
  if (cachedTranscript) {
    return {
      audioPath,
      durationSeconds,
      failedChunks: 0,
      segment: cachedTranscript,
    };
  }

  let processingSegment = segment;
  try {
    assertPersonalProcessingActive(job);
    processingSegment = await markPersonalRecordingUploadSegmentProcessing(
      segment,
      personalMediaClaimForJob(job, instanceId),
    );
    const transcription = await transcribeNormalizedAudio(
      job,
      audioPath,
      path.dirname(audioPath),
    );
    const transcriptSegment = buildRecordingSegment({
      job,
      source,
      transcript: transcription.text,
      startedAt: segment.startedAt,
    });
    if (transcription.failedChunks > 0) {
      assertPersonalProcessingActive(job);
      await markPersonalRecordingUploadSegmentFailed(
        processingSegment,
        new Error("One or more transcription chunks failed."),
        personalMediaClaimForJob(job, instanceId),
      );
      return {
        audioPath,
        durationSeconds,
        failedChunks: transcription.failedChunks,
        segment: transcriptSegment,
      };
    }
    assertPersonalProcessingActive(job);
    const transcriptArtifact = buildRecordingSegmentTranscriptArtifact(
      job,
      segment,
      transcriptSegment,
    );
    const transcriptS3Key = await uploadObjectToS3(
      buildRecordingSegmentTranscriptKey(job, segment),
      JSON.stringify(transcriptArtifact, null, 2),
      "application/json",
      { signal: personalUploadSignal(job) },
    );
    assertPersonalProcessingActive(job);
    await markPersonalRecordingUploadSegmentProcessed(
      processingSegment,
      {
        transcriptS3Key,
      },
      personalMediaClaimForJob(job, instanceId),
    );
    return {
      audioPath,
      durationSeconds,
      failedChunks: 0,
      segment: transcriptSegment,
    };
  } catch (error) {
    assertPersonalProcessingActive(job);
    await markPersonalRecordingUploadSegmentFailed(
      processingSegment,
      error,
      personalMediaClaimForJob(job, instanceId),
    );
    throw error;
  }
};

export const processPersonalRecordingSegmentSource = async (
  job: PersonalMediaUploadJobRecord,
  source: PersonalRecordingSourceRecord,
  segments: PersonalRecordingSegmentRecord[],
  workDir: string,
  instanceId: string,
): Promise<ProcessedPersonalRecordingSource> => {
  const sourceDir = path.join(workDir, source.sourceId);
  await fs.mkdir(sourceDir, { recursive: true });
  const diarized = await diarizeRecordingSourceIfEnabled(
    {
      job,
      source,
      segments,
      sourceDir,
      signal: personalUploadSignal(job),
      // The final attempt only reuses a saved checkpoint, so a slow or failing
      // provider cannot cost the recording its last try.
      allowProviderCall: !acceptsPartialTranscription(job),
    },
    {
      downloadAndNormalize: downloadAndNormalizeRecordingSegment,
      concatForPlayback: concatAudioFiles,
      probeDurationSeconds: probeMediaDurationSeconds,
      updateProgress: () =>
        updatePersonalRecordingProcessingProgress(job, instanceId),
      // A getter keeps the claim's timestamp current at each write.
      get claim() {
        return personalMediaClaimForJob(job, instanceId);
      },
    },
  );
  if (diarized) return diarized;
  const processedSegments: Array<{
    audioPath: string;
    durationSeconds: number;
    failedChunks: number;
    segment: TranscriptSegment;
  }> = [];
  for (const segment of segments) {
    processedSegments.push(
      await processPersonalRecordingSegment(
        job,
        source,
        segment,
        sourceDir,
        instanceId,
      ),
    );
    await updatePersonalRecordingProcessingProgress(job, instanceId);
  }
  const audioPath = path.join(sourceDir, "audio.mp3");
  await concatAudioFiles(
    processedSegments.map((segment) => segment.audioPath),
    audioPath,
    personalUploadSignal(job),
  );
  return {
    audioPath,
    durationSeconds: processedSegments.reduce(
      (sum, segment) => sum + segment.durationSeconds,
      0,
    ),
    failedChunks: processedSegments.reduce(
      (sum, segment) => sum + segment.failedChunks,
      0,
    ),
    segments: processedSegments.map((segment) => segment.segment),
  };
};
