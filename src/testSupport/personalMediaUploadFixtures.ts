import type { DiarizationResult } from "../services/deepgramDiarizationService";
import type { PausedDesktopDraftRecord } from "../types/deploymentControl";
import type {
  PersonalMediaUploadJobRecord,
  PersonalRecordingSegmentRecord,
} from "../types/db";

/** A WAV upload before any worker has claimed an attempt. */
export function buildQueuedWavUpload(
  uploadId: string,
  timestamp = "now",
): PersonalMediaUploadJobRecord {
  return {
    uploadId,
    ownerUserId: "synthetic-owner",
    status: "queued",
    mediaKind: "audio",
    sourceS3Key: "synthetic-source",
    contentType: "audio/wav",
    fileSize: 10,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function buildPendingMicSegment({
  uploadId,
  ownerUserId,
}: Pick<
  PersonalMediaUploadJobRecord,
  "uploadId" | "ownerUserId"
>): PersonalRecordingSegmentRecord {
  return {
    uploadId,
    ownerUserId,
    segmentKey: "source#0",
    sourceId: "source",
    sequence: 0,
    kind: "owner_mic",
    label: "Synthetic",
    sourceS3Key: "synthetic-source",
    contentType: "audio/wav",
    fileSize: 10,
    checksumSha256: "a".repeat(64),
    durationMillis: 100,
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:00:00.100Z",
    status: "pending_upload",
    createdAt: "now",
    updatedAt: "now",
  };
}

export const buildJob = (): PersonalMediaUploadJobRecord => ({
  uploadId: "upload-1",
  ownerUserId: "user-1",
  status: "queued",
  attempts: 1,
  processingClaimId: "synthetic-claim",
  processingOwnerInstanceId: "instance-1",
  claimExpiresAt: 2_000_000_000,
  artifactAttempts: Object.fromEntries(
    [1, 2, 3].map((attempt) => {
      const prefix = `personal/user-1/upload-1/attempt-${attempt}/`;
      return [
        String(attempt),
        {
          prefix,
          audioS3Key: `${prefix}audio.mp3`,
          transcriptS3Key: `${prefix}transcript.json`,
        },
      ];
    }),
  ),
  mediaKind: "audio",
  sourceS3Key: "personal-media-uploads/user-1/upload-1/source.mp3",
  contentType: "audio/mpeg",
  fileSize: 1234,
  createdAt: "2026-01-06T18:00:00.000Z",
  updatedAt: "2026-01-06T18:00:00.000Z",
});

export const buildDesktopJob = (): PersonalMediaUploadJobRecord => ({
  ...buildJob(),
  uploadOrigin: "desktop_recording",
  sourceS3Key: "personal-media-uploads/user-1/upload-1/segments/",
  sourceManifest: [{ sourceId: "owner_mic", kind: "owner_mic", label: "Me" }],
  contentType: "audio/wav",
  fileSize: 2000,
  status: "processing",
  processingOwnerInstanceId: "instance-1",
});

const segmentSecond = (second: number) =>
  new Date(Date.UTC(2026, 0, 6, 18, 0, second)).toISOString();

export const buildSegment = (
  sequence: number,
  status: PersonalRecordingSegmentRecord["status"] = "submitted",
  source: "owner_mic" | "system_output" = "owner_mic",
): PersonalRecordingSegmentRecord => ({
  uploadId: "upload-1",
  segmentKey: `${source}#${String(sequence).padStart(6, "0")}`,
  ownerUserId: "user-1",
  sourceId: source,
  sequence,
  kind: source,
  label: source === "owner_mic" ? "Me" : "System/Other",
  sourceS3Key: `personal-media-uploads/user-1/upload-1/segments/${source}-${String(sequence).padStart(6, "0")}.wav`,
  contentType: "audio/wav",
  fileSize: 1000,
  checksumSha256: "a".repeat(64),
  durationMillis: 1000,
  startedAt: segmentSecond(sequence),
  endedAt: segmentSecond(sequence + 1),
  status,
  createdAt: "2026-01-06T18:00:00.000Z",
  updatedAt: "2026-01-06T18:00:00.000Z",
});

export const buildDesktopJobWithSystemSource =
  (): PersonalMediaUploadJobRecord => ({
    ...buildDesktopJob(),
    sourceManifest: [
      { sourceId: "owner_mic", kind: "owner_mic", label: "Me" },
      {
        sourceId: "system_output",
        kind: "system_output",
        label: "System/Other",
      },
    ],
  });

export const buildMicAndSystemSegments = () => [
  buildSegment(0),
  buildSegment(1),
  buildSegment(0, "submitted", "system_output"),
  buildSegment(1, "submitted", "system_output"),
];

export const twoSpeakerDiarizationResult = (): DiarizationResult => ({
  words: [
    { text: "Hello", startSeconds: 0.1, endSeconds: 0.4, speaker: 0 },
    { text: "Hi", startSeconds: 1.2, endSeconds: 1.5, speaker: 1 },
  ],
  requestId: "request-1",
  audioSeconds: 2,
});

export const buildPausedDesktopDraftMarker = (
  job: Pick<PersonalMediaUploadJobRecord, "uploadId" | "ownerUserId">,
  overrides: Partial<PausedDesktopDraftRecord> = {},
): PausedDesktopDraftRecord => ({
  pk: `UPLOAD#${job.uploadId}`,
  sk: "PAUSED_DRAFT",
  recordType: "paused_desktop_draft",
  protocolVersion: 1,
  uploadId: job.uploadId,
  ownerUserId: job.ownerUserId,
  operationId: "synthetic-operation",
  manifestSha256: "a".repeat(64),
  preservedCaptureSha256: "b".repeat(64),
  createdAt: 100,
  ...overrides,
});

export function heldOperation() {
  let release!: () => void;
  let enter!: () => void;
  const started = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    started,
    release,
    wait: async () => {
      enter();
      await waiting;
    },
  };
}
