import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  checkpointArtifactSchema,
  type CheckpointArtifact,
  type CheckpointArtifactInput,
  type CheckpointObject,
  type RecordingCaptureProvenance,
  type RecordingCheckpoint,
  type RecordingManifest,
} from "../types/recordingCheckpoint";
import { getRecordingArtifactFolder } from "./uploadService";

export const checkpointChecksum = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

export const artifactIdentity = (
  item: Pick<CheckpointArtifact, "kind" | "sourceId" | "sequence">,
) => JSON.stringify([item.kind, item.sourceId, item.sequence]);

export function checkpointAttemptFolder(
  capture: RecordingCaptureProvenance,
  artifactFolder: string,
): string {
  return `${artifactFolder}checkpoints/v1/${capture.executionVersion}-${encodeURIComponent(capture.ownerInstanceId)}/`;
}

function objectRef(key: string, bytes: Uint8Array): CheckpointObject {
  return {
    key,
    checksumSha256: checkpointChecksum(bytes),
    byteLength: bytes.byteLength,
  };
}

export function artifactRef(
  capture: RecordingCaptureProvenance,
  input: CheckpointArtifactInput,
  folder: string,
): CheckpointArtifact {
  if (checkpointChecksum(input.bytes) !== input.checksumSha256)
    throw new Error("Checkpoint checksum mismatch");
  const key = `${checkpointAttemptFolder(capture, folder)}${input.kind}/${encodeURIComponent(input.sourceId)}/${input.sequence}-${input.checksumSha256}`;
  const artifact = checkpointArtifactSchema.parse({
    kind: input.kind,
    sourceId: input.sourceId,
    sequence: input.sequence,
    coverage: input.coverage,
    contentType: input.contentType,
    ...(input.kind === "audio"
      ? {
          format: input.format,
          ...(input.timing ? { timing: input.timing } : {}),
        }
      : {}),
    object: objectRef(key, input.bytes),
  });
  if (artifact.kind === "audio") validateCheckpointPcm(artifact);
  return artifact;
}

export function validateCheckpointPcm(
  artifact: Extract<CheckpointArtifact, { kind: "audio" }>,
) {
  const frameSize = artifact.format.channels * 2;
  if (
    artifact.object.byteLength === 0 ||
    artifact.object.byteLength % frameSize !== 0
  )
    throw new Error("Checkpoint PCM frame size mismatch");
  if (artifact.coverage.kind === "known") {
    const duration = artifact.coverage.intervals.reduce(
      (sum, interval) => sum + interval.durationMs,
      0,
    );
    if (
      Math.abs(
        duration -
          (artifact.object.byteLength /
            frameSize /
            artifact.format.sampleRate) *
            1000,
      ) > 0.000001
    )
      throw new Error("Checkpoint PCM duration mismatch");
  }
}

export function mergeArtifacts(
  previous: RecordingManifest | undefined,
  additions: CheckpointArtifact[],
) {
  const artifacts = [...(previous?.artifacts ?? [])];
  for (const reference of additions) {
    const existing = artifacts.find(
      (item) => artifactIdentity(item) === artifactIdentity(reference),
    );
    if (existing && !isDeepStrictEqual(existing, reference))
      throw new Error("Conflicting checkpoint segment identity");
    if (!existing) artifacts.push(reference);
  }
  return artifacts;
}

type CheckpointContent = Pick<
  RecordingManifest,
  "capture" | "captureState" | "coverage" | "artifacts"
>;

export function prepareCheckpointManifest(
  checkpoint: RecordingCheckpoint | undefined,
  previous: RecordingManifest | undefined,
  content: CheckpointContent,
): {
  checkpoint: RecordingCheckpoint;
  manifest: RecordingManifest;
  bytes?: Buffer;
} {
  const { capture, captureState: state, coverage, artifacts } = content;
  if (
    checkpoint &&
    previous &&
    artifacts.length === previous.artifacts.length &&
    isDeepStrictEqual(state, previous.captureState)
  ) {
    // An unchanged revision retains the exact saved coverage metadata.
    return { checkpoint, manifest: previous };
  }

  const folder =
    previous?.artifactFolder ?? getRecordingArtifactFolder(capture);
  const manifest: RecordingManifest = {
    artifactFolder: folder,
    schemaVersion: 1,
    revision: (checkpoint?.revision ?? 0) + 1,
    capture,
    captureState: state,
    coverage,
    artifacts,
  };
  const bytes = Buffer.from(JSON.stringify(manifest));
  const reference = objectRef(
    `${checkpointAttemptFolder(capture, folder)}manifests/${manifest.revision}-${checkpointChecksum(bytes)}.json`,
    bytes,
  );
  return {
    manifest,
    bytes,
    checkpoint: {
      artifactFolder: folder,
      schemaVersion: 1,
      revision: manifest.revision,
      capture,
      manifest: reference,
    },
  };
}
