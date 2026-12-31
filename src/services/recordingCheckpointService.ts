import { config } from "./configService";
import { isDeepStrictEqual } from "node:util";
import { getMeetingHistoryTransitionRepository } from "../repositories/meetingHistoryTransitions";
import type { MeetingHistoryTransitionRepository } from "../repositories/meetingHistoryTransitions";
import type {
  HistoryTransition,
  CheckpointPublication,
  SessionReservation,
} from "../types/deploymentControl";
import type { MeetingHistory } from "../types/db";
import type { MeetingData } from "../types/meeting-data";
import type { MeetingStatus } from "../types/meetingLifecycle";
import {
  recordingCaptureProvenanceSchema,
  recordingCaptureStateSchema,
  recordingCheckpointSchema,
  recordingManifestSchema,
  type CaptureCoverage,
  type CheckpointAppendResult,
  type CheckpointArtifact,
  type CheckpointArtifactInput,
  type CheckpointObject,
  type CheckpointSegmentInput,
  type RecordingCaptureProvenance,
  type RecordingCaptureState,
  type RecordingCheckpoint,
  type RecordingCoverage,
  type RecordingManifest,
} from "../types/recordingCheckpoint";
import {
  fetchObjectBytesFromS3,
  getStoredObjectMetadata,
  uploadObjectToS3,
} from "./storageService";
import { getRecordingArtifactFolder } from "./uploadService";
import {
  artifactIdentity,
  artifactRef,
  checkpointAttemptFolder,
  checkpointChecksum,
  mergeArtifacts,
  prepareCheckpointManifest,
  validateCheckpointPcm,
} from "./recordingCheckpointManifest";

export const CHECKPOINT_VERIFICATION_CONCURRENCY = 16;

export type RecordingCheckpointMeeting = Pick<
  MeetingData,
  | "reservation"
  | "meetingId"
  | "guildId"
  | "ownershipSignal"
  | "captureStartedAt"
  | "transcribeMeeting"
  | "generateNotes"
  | "recordingCaptureState"
  | "recordingCheckpoint"
> & { voiceChannel: Pick<MeetingData["voiceChannel"], "id"> };
type Repository = MeetingHistoryTransitionRepository;
type Objects = {
  upload: typeof uploadObjectToS3;
  read: typeof fetchObjectBytesFromS3;
  inspect: typeof getStoredObjectMetadata;
};
/**
 * How saved audio is checked. Every piece was read back and checksummed when it
 * was saved under a write-once key, so "size" only confirms it is still there.
 * Text is always checked by checksum.
 */
export type AudioCheck = "checksum" | "size";
export type CheckpointFlushInput = {
  ownership?: CheckpointPublication["ownership"];
  capture: RecordingCaptureProvenance;
  captureState?: RecordingCaptureState;
  expectedStatus: MeetingStatus;
  previous: RecordingCheckpoint | undefined;
  artifacts: readonly CheckpointArtifactInput[];
  signal?: AbortSignal;
};
export type CheckpointFlushResult = CheckpointAppendResult;

const unknownCoverage = (
  reason: Extract<CaptureCoverage, { kind: "unknown" }>["reason"],
): CaptureCoverage => ({
  kind: "unknown",
  reason,
  detectedAt: new Date().toISOString(),
});
const isCaptureStatus = (status: MeetingStatus) =>
  ["starting", "in_progress", "processing"].includes(status);
function audioCoverage(artifacts: CheckpointArtifact[]): RecordingCoverage {
  const audio = artifacts.filter((item) => item.kind === "audio");
  // Reconciled sample positions preserve duration, not exact physical wall time.
  if (
    audio.some(
      (item) =>
        item.coverage.kind === "unknown" ||
        (item.timing?.maxCursorAdjustmentMs ?? 0) > 0,
    )
  )
    return { kind: "unknown" };
  return {
    kind: "known",
    intervals: audio.flatMap((item) =>
      item.coverage.kind === "known" ? item.coverage.intervals : [],
    ),
  };
}
function savedDuration(
  intervals: Extract<RecordingCoverage, { kind: "known" }>["intervals"],
) {
  let duration = 0;
  let end = 0;
  for (const interval of [...intervals].sort(
    (a, b) => a.startOffsetMs - b.startOffsetMs,
  )) {
    const nextEnd = interval.startOffsetMs + interval.durationMs;
    duration += Math.max(0, nextEnd - Math.max(end, interval.startOffsetMs));
    end = Math.max(end, nextEnd);
  }
  return { duration, end };
}
/**
 * The coverage a manifest claims, read without downloading any piece. Pieces
 * are not verified, so it fits timing decisions, not what can be recovered.
 */
export function manifestCaptureCoverage(
  manifest: RecordingManifest,
): CaptureCoverage {
  return confirmedCoverage(
    manifest.capture,
    manifest.artifacts,
    manifest.captureState,
  );
}
function confirmedCoverage(
  capture: RecordingCaptureProvenance,
  artifacts: CheckpointArtifact[],
  state: RecordingCaptureState,
): CaptureCoverage {
  const stoppedAt =
    state.kind === "complete" || state.kind === "interrupted"
      ? state.endedAt
      : undefined;
  const stop = stoppedAt ? { stoppedAt } : {};
  if (!capture.captureStartedAt)
    return { ...unknownCoverage("capture_start_unknown"), ...stop };
  const source = audioCoverage(artifacts);
  if (source.kind === "unknown")
    return { ...unknownCoverage("source_intervals_unknown"), ...stop };
  if (!source.intervals.length)
    return { ...unknownCoverage("no_verified_audio"), ...stop };
  const saved = savedDuration(source.intervals);
  return {
    kind: "verified",
    intervals: source.intervals,
    savedDurationMs: saved.duration,
    lastConfirmedCaptureAt: new Date(
      Date.parse(capture.captureStartedAt) + saved.end,
    ).toISOString(),
    ...stop,
  };
}
function validateCaptureHistory(
  row: MeetingHistory | undefined,
  capture: RecordingCaptureProvenance,
) {
  if (
    !row ||
    row.channelId !== capture.channelId ||
    row.meetingId !== capture.meetingId ||
    Date.parse(row.timestamp) !== Date.parse(capture.reservedAt) ||
    row.transcribeMeeting !== capture.requested.transcribeMeeting ||
    row.generateNotes !== capture.requested.generateNotes
  )
    throw new Error("Checkpoint history or requested settings mismatch");
}
function sameCheckpoint(
  left: RecordingCheckpoint | undefined,
  right: RecordingCheckpoint | undefined,
) {
  if (!left || !right) return left === right;
  return isDeepStrictEqual(
    recordingCheckpointSchema.parse(left),
    recordingCheckpointSchema.parse(right),
  );
}
function assertCompleteCapturePreserved(
  state: RecordingCaptureState,
  known: RecordingCaptureState | undefined,
) {
  if (
    known?.kind === "complete" &&
    !isDeepStrictEqual(recordingCaptureStateSchema.parse(known), state)
  )
    throw new Error("Known complete capture cannot be relabeled");
}
function captureState(
  input: CheckpointFlushInput,
  previous?: RecordingManifest,
): RecordingCaptureState {
  const state = recordingCaptureStateSchema.parse(
    input.captureState ?? previous?.captureState ?? { kind: "unknown" },
  );
  if (
    "startedAt" in state &&
    state.startedAt !== input.capture.captureStartedAt
  )
    throw new Error(
      "Capture state start differs from actual capture provenance",
    );
  if (
    "endedAt" in state &&
    state.endedAt &&
    state.startedAt &&
    Date.parse(state.endedAt) < Date.parse(state.startedAt)
  )
    throw new Error("Capture stop precedes capture start");
  return state;
}

function meetingCaptureProvenance(
  meeting: RecordingCheckpointMeeting,
  reservation: Extract<SessionReservation, { sessionMode: "meeting" }>,
): RecordingCaptureProvenance {
  return {
    ...reservation.historyKey,
    meetingId: reservation.meetingId,
    channelId: meeting.voiceChannel.id,
    ownerInstanceId: reservation.ownerInstanceId,
    executionVersion: reservation.executionVersion,
    reservedAt: new Date(reservation.reservedAt).toISOString(),
    captureStartedAt: meeting.captureStartedAt?.toISOString() ?? null,
    requested: {
      transcribeMeeting: meeting.transcribeMeeting,
      generateNotes: meeting.generateNotes,
    },
  };
}

function checkpointTransition(
  key: HistoryTransition["key"],
  input: CheckpointFlushInput,
  checkpoint: RecordingCheckpoint,
): HistoryTransition {
  const { capture } = input;
  const patch =
    checkpoint === input.previous
      ? { updatedAt: new Date().toISOString() }
      : // The finisher reads updatedAt as the time of the last checkpoint.
        { checkpoint, updatedAt: new Date().toISOString() };
  return {
    key,
    expectedMeetingId: capture.meetingId,
    expectedOwnerInstanceId: capture.ownerInstanceId,
    expectedExecutionVersion: capture.executionVersion,
    expectedStatus: input.expectedStatus,
    expectedCheckpointRevision: input.previous?.revision ?? 0,
    patch,
    signal: input.signal,
    ...(input.ownership
      ? {
          checkpointPublication: {
            kind: "checkpoint_publication" as const,
            ownership: input.ownership,
            now: Math.floor(Date.now() / 1000),
          },
        }
      : {}),
  };
}

// Only the final drain can certify a remote capture as complete.
function checkpointPublicationState(
  state: RecordingCaptureState | undefined,
  producerSession: boolean,
  artifactCount: number,
) {
  if (
    config.storage.notesFinishFunction &&
    producerSession &&
    artifactCount > 0 &&
    state?.kind === "complete"
  )
    return { kind: "capturing" as const, startedAt: state.startedAt };
  return state;
}

export function createRecordingCheckpointService(
  dependencies: { repository: Repository; objects: Objects } = {
    repository: getMeetingHistoryTransitionRepository(),
    objects: {
      upload: uploadObjectToS3,
      read: fetchObjectBytesFromS3,
      inspect: getStoredObjectMetadata,
    },
  },
  producerSession = false,
) {
  const { repository, objects } = dependencies;
  let acknowledged:
    | { checkpoint: RecordingCheckpoint; manifest: RecordingManifest }
    | undefined;
  let pinnedCapture: RecordingCaptureProvenance | undefined;
  let pinnedOwnership: CheckpointPublication["ownership"] | undefined;
  let compressManifests: boolean | undefined;
  let publishing = false;
  async function verifiedBytes(
    reference: CheckpointObject,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const bytes = await objects.read(reference.key, signal);
    signal?.throwIfAborted();
    if (
      !bytes ||
      bytes.byteLength !== reference.byteLength ||
      checkpointChecksum(bytes) !== reference.checksumSha256
    )
      return undefined;
    return bytes;
  }
  async function preserve(
    reference: CheckpointObject,
    bytes: Uint8Array,
    contentType: string,
    signal?: AbortSignal,
    compressCheckpointManifest?: boolean,
  ) {
    signal?.throwIfAborted();
    await objects.upload(reference.key, bytes, contentType, {
      immutable: true,
      signal,
      compressCheckpointManifest,
    });
    signal?.throwIfAborted();
    if (!(await verifiedBytes(reference, signal)))
      throw new Error("Checkpoint object was not preserved");
  }
  async function loadManifest(
    checkpoint: RecordingCheckpoint,
    signal?: AbortSignal,
  ): Promise<RecordingManifest> {
    const pointer = recordingCheckpointSchema.parse(checkpoint);
    const prefix = checkpointAttemptFolder(
      pointer.capture,
      pointer.artifactFolder,
    );
    if (
      !pointer.artifactFolder.endsWith(
        getRecordingArtifactFolder(pointer.capture, ""),
      ) ||
      pointer.manifest.key !==
        `${prefix}manifests/${pointer.revision}-${pointer.manifest.checksumSha256}.json`
    )
      throw new Error("Checkpoint manifest binding mismatch");
    const bytes = await verifiedBytes(pointer.manifest, signal);
    if (!bytes) throw new Error("Checkpoint manifest was not preserved");
    const manifest = recordingManifestSchema.parse(
      JSON.parse(Buffer.from(bytes).toString("utf8")),
    );
    if (
      !isDeepStrictEqual(manifest.capture, pointer.capture) ||
      manifest.revision !== pointer.revision ||
      manifest.artifactFolder !== pointer.artifactFolder
    )
      throw new Error("Checkpoint capture binding mismatch");
    const identities = new Set<string>();
    for (const item of manifest.artifacts) {
      const expected = `${prefix}${item.kind}/${encodeURIComponent(item.sourceId)}/${item.sequence}-${item.object.checksumSha256}`;
      if (
        item.object.key !== expected ||
        identities.has(artifactIdentity(item))
      )
        throw new Error("Checkpoint artifact binding mismatch");
      if (item.kind === "audio") validateCheckpointPcm(item);
      identities.add(artifactIdentity(item));
    }
    return manifest;
  }
  async function hasSavedSize(
    reference: CheckpointObject,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const stored = await objects.inspect(reference.key, signal);
    signal?.throwIfAborted();
    return stored?.contentLength === reference.byteLength;
  }
  async function verifyArtifacts(
    artifacts: CheckpointArtifact[],
    signal?: AbortSignal,
    audioCheck: AudioCheck = "checksum",
  ) {
    const verified: CheckpointArtifact[] = [];
    const missing: CheckpointArtifact[] = [];
    for (
      let start = 0;
      start < artifacts.length;
      start += CHECKPOINT_VERIFICATION_CONCURRENCY
    ) {
      const batch = artifacts.slice(
        start,
        start + CHECKPOINT_VERIFICATION_CONCURRENCY,
      );
      // Keep only verification results, and settle every issued read before returning failure.
      const results = await Promise.allSettled(
        batch.map(async (item) =>
          item.kind === "audio" && audioCheck === "size"
            ? hasSavedSize(item.object, signal)
            : Boolean(await verifiedBytes(item.object, signal)),
        ),
      );
      for (const [index, result] of results.entries()) {
        if (result.status === "rejected") throw result.reason;
        (result.value ? verified : missing).push(batch[index]);
      }
    }
    return { verified, missing };
  }
  async function read(
    checkpoint: RecordingCheckpoint,
    signal?: AbortSignal,
    audioCheck?: AudioCheck,
  ) {
    const manifest = await loadManifest(checkpoint, signal);
    const result = await verifyArtifacts(
      manifest.artifacts,
      signal,
      audioCheck,
    );
    return {
      manifest,
      ...result,
      audioCoverage: audioCoverage(result.verified),
      coverage: confirmedCoverage(
        manifest.capture,
        result.verified,
        manifest.captureState,
      ),
    };
  }

  function artifactsForVerification(
    artifacts: CheckpointArtifact[],
    previous: RecordingCheckpoint | undefined,
  ) {
    const retained =
      producerSession &&
      acknowledged &&
      sameCheckpoint(acknowledged.checkpoint, previous)
        ? acknowledged.manifest.artifacts
        : [];
    const retainedIds = new Set(retained.map(artifactIdentity));
    const additions = artifacts.filter(
      (item) => !retainedIds.has(artifactIdentity(item)),
    );
    return { retained, additions };
  }

  async function publish(
    input: CheckpointFlushInput,
    artifacts: CheckpointArtifact[],
    previous: RecordingManifest | undefined,
  ): Promise<CheckpointAppendResult> {
    const capture = input.capture;
    const state = captureState(input, previous);
    assertCompleteCapturePreserved(state, previous?.captureState);
    const key = {
      guildId: capture.guildId,
      channelId_timestamp: capture.channelId_timestamp,
    };
    const row = await repository.getMeetingHistory(key, input.signal);
    input.signal?.throwIfAborted();
    validateCaptureHistory(row, capture);
    assertCompleteCapturePreserved(state, row?.capture);
    const { retained, additions } = artifactsForVerification(
      artifacts,
      input.previous,
    );
    const checked = await verifyArtifacts(additions, input.signal);
    const coverage = confirmedCoverage(
      capture,
      [...retained, ...checked.verified],
      state,
    );
    if (!sameCheckpoint(row?.checkpoint, input.previous))
      return { kind: "stale_owner", coverage };
    if (checked.missing.length)
      return { kind: "preservation_failed", coverage };

    const { checkpoint, manifest, bytes } = prepareCheckpointManifest(
      input.previous,
      previous,
      {
        capture,
        captureState: state,
        coverage,
        artifacts,
      },
    );
    if (bytes) {
      await preserve(
        checkpoint.manifest,
        bytes,
        "application/json",
        input.signal,
        compressManifests,
      );
    }
    input.signal?.throwIfAborted();
    const transition = checkpointTransition(key, input, checkpoint);
    const result = await repository.transitionMeetingHistory(transition);
    input.signal?.throwIfAborted();
    if (result === "applied" && producerSession) {
      acknowledged = { checkpoint, manifest };
    }
    return result === "applied"
      ? { kind: "committed", checkpoint, coverage }
      : { kind: "stale_owner", coverage };
  }
  async function readForProducer(
    checkpoint: RecordingCheckpoint,
    signal?: AbortSignal,
  ) {
    if (
      !producerSession ||
      !acknowledged ||
      !sameCheckpoint(acknowledged.checkpoint, checkpoint)
    )
      return read(checkpoint, signal);
    const manifest = await loadManifest(checkpoint, signal);
    if (!isDeepStrictEqual(manifest, acknowledged.manifest))
      throw new Error("Producer manifest changed");
    return { manifest, coverage: manifest.coverage, missing: [] };
  }
  async function flushInternal(
    input: CheckpointFlushInput,
  ): Promise<CheckpointAppendResult> {
    if (!isCaptureStatus(input.expectedStatus))
      return {
        kind: "stale_owner",
        coverage: unknownCoverage("verification_failed"),
      };
    input = {
      ...input,
      capture: recordingCaptureProvenanceSchema.parse(input.capture),
    };
    captureState(input);
    // Validate checksums/PCM before starting storage work. Invalid inputs are programmer errors.
    const folder =
      input.previous?.artifactFolder ??
      getRecordingArtifactFolder(input.capture);
    const additions = input.artifacts.map((item) => ({
      item,
      reference: artifactRef(input.capture, item, folder),
    }));
    let previous: RecordingManifest | undefined;
    let coverage = unknownCoverage("verification_failed");
    try {
      if (input.previous) {
        const saved = await readForProducer(input.previous, input.signal);
        previous = saved.manifest;
        coverage = saved.coverage;
        if (producerSession && saved.missing.length)
          return { kind: "preservation_failed", coverage };
      }
    } catch {
      return { kind: "preservation_failed", coverage };
    }
    if (previous && !isDeepStrictEqual(previous.capture, input.capture))
      throw new Error("Checkpoint capture changed");
    const artifacts = mergeArtifacts(
      previous,
      additions.map(({ reference }) => reference),
    );
    let row: MeetingHistory | undefined;
    try {
      row = await repository.getMeetingHistory(
        {
          guildId: input.capture.guildId,
          channelId_timestamp: input.capture.channelId_timestamp,
        },
        input.signal,
      );
    } catch {
      return { kind: "preservation_failed", coverage };
    }
    validateCaptureHistory(row, input.capture);
    try {
      for (const { item, reference } of additions)
        await preserve(
          reference.object,
          item.bytes,
          item.contentType,
          input.signal,
        );
      return await publish(input, artifacts, previous);
    } catch {
      return { kind: "preservation_failed", coverage };
    }
  }
  async function flush(
    input: CheckpointFlushInput,
  ): Promise<CheckpointAppendResult> {
    if (!producerSession) return flushInternal(input);
    if (
      publishing ||
      !input.ownership ||
      (pinnedOwnership &&
        !isDeepStrictEqual(pinnedOwnership, input.ownership)) ||
      (pinnedCapture && !isDeepStrictEqual(pinnedCapture, input.capture)) ||
      (acknowledged && !sameCheckpoint(acknowledged.checkpoint, input.previous))
    )
      return {
        kind: "stale_owner",
        coverage: unknownCoverage("verification_failed"),
      };
    pinnedCapture ??= recordingCaptureProvenanceSchema.parse(input.capture);
    pinnedOwnership ??= { ...input.ownership };
    // Older finish workers may require plain JSON. Once we see an existing
    // checkpoint before our first commit, even a retry without it stays plain.
    if (!acknowledged && input.previous) compressManifests = false;
    compressManifests ??= config.storage.compressCheckpointManifests;
    publishing = true;
    try {
      return await flushInternal(input);
    } finally {
      publishing = false;
    }
  }
  async function forMeeting(
    meeting: RecordingCheckpointMeeting,
    artifacts: CheckpointArtifactInput[],
    signal?: AbortSignal,
  ): Promise<CheckpointAppendResult> {
    const originalReservation = meeting.reservation;
    if (
      !originalReservation ||
      originalReservation.sessionMode !== "meeting" ||
      !meeting.ownershipSignal
    )
      return {
        kind: "preservation_failed",
        coverage: unknownCoverage("verification_failed"),
      };
    const reservation = { ...originalReservation };
    if (
      meeting.meetingId !== reservation.meetingId ||
      meeting.guildId !== reservation.guildId
    )
      return {
        kind: "stale_owner",
        coverage: unknownCoverage("verification_failed"),
      };
    const effectiveSignal = signal
      ? AbortSignal.any([signal, meeting.ownershipSignal])
      : meeting.ownershipSignal;
    if (effectiveSignal.aborted)
      return {
        kind: "stale_owner",
        coverage: unknownCoverage("verification_failed"),
      };
    let row: MeetingHistory | undefined;
    try {
      row = await repository.getMeetingHistory(
        reservation.historyKey,
        effectiveSignal,
      );
    } catch {
      return {
        kind: "preservation_failed",
        coverage: unknownCoverage("verification_failed"),
      };
    }
    if (
      !row?.status ||
      row.ownerInstanceId !== reservation.ownerInstanceId ||
      row.executionVersion !== reservation.executionVersion
    )
      return {
        kind: "stale_owner",
        coverage: unknownCoverage("verification_failed"),
      };
    const result = await flush({
      ownership: {
        guildId: reservation.guildId,
        meetingId: reservation.meetingId,
        ownerInstanceId: reservation.ownerInstanceId,
        executionVersion: reservation.executionVersion,
        voiceOperationAttemptId: reservation.voiceOperationAttemptId,
        sessionMode: reservation.sessionMode,
      },
      capture: meetingCaptureProvenance(meeting, reservation),
      captureState: checkpointPublicationState(
        meeting.recordingCaptureState,
        producerSession,
        artifacts.length,
      ),
      previous: meeting.recordingCheckpoint,
      expectedStatus: row.status,
      artifacts,
      signal: effectiveSignal,
    });
    if (result.kind === "committed")
      meeting.recordingCheckpoint = result.checkpoint;
    return result;
  }
  function appendRecordingCheckpoint(
    meeting: RecordingCheckpointMeeting,
    segment: CheckpointSegmentInput,
  ) {
    const coverage: RecordingCoverage =
      segment.startOffsetMs === null
        ? { kind: "unknown" }
        : {
            kind: "known",
            intervals: [
              {
                sourceId: segment.sourceId,
                startOffsetMs: segment.startOffsetMs,
                durationMs: segment.durationMs,
              },
            ],
          };
    return forMeeting(meeting, [
      {
        kind: "audio",
        sourceId: segment.sourceId,
        sequence: segment.sequence,
        format: segment.format,
        contentType: "application/octet-stream",
        coverage,
        bytes: segment.bytes,
        checksumSha256: segment.checksumSha256,
      },
    ]);
  }
  async function flushRecordingCheckpoint(
    meeting: RecordingCheckpointMeeting,
    options: { signal: AbortSignal },
  ) {
    return (await forMeeting(meeting, [], options.signal)).coverage;
  }
  return {
    flush,
    appendArtifactsRecordingCheckpoint: forMeeting,
    createProducerSession: () =>
      createRecordingCheckpointService(dependencies, true),
    append: (
      input: Omit<CheckpointFlushInput, "artifacts"> & {
        artifact: CheckpointArtifactInput;
      },
    ) => flush({ ...input, artifacts: [input.artifact] }),
    readMetadata: loadManifest,
    read,
    readVerifiedObject: verifiedBytes,
    appendRecordingCheckpoint,
    flushRecordingCheckpoint,
  };
}
export function appendRecordingCheckpoint(
  meeting: MeetingData,
  segment: CheckpointSegmentInput,
): Promise<CheckpointAppendResult> {
  return createRecordingCheckpointService().appendRecordingCheckpoint(
    meeting,
    segment,
  );
}
export function flushRecordingCheckpoint(
  meeting: MeetingData,
  options: { signal: AbortSignal },
): Promise<CaptureCoverage> {
  return createRecordingCheckpointService().flushRecordingCheckpoint(
    meeting,
    options,
  );
}

const producerSessions = new WeakMap<
  MeetingData,
  ReturnType<typeof createRecordingCheckpointService>
>();
export function appendMeetingCheckpointArtifacts(
  meeting: MeetingData,
  artifacts: readonly CheckpointArtifactInput[],
  signal: AbortSignal,
) {
  let session = producerSessions.get(meeting);
  if (!session) {
    session = createRecordingCheckpointService().createProducerSession();
    producerSessions.set(meeting, session);
  }
  return session.appendArtifactsRecordingCheckpoint(
    meeting,
    [...artifacts],
    signal,
  );
}
