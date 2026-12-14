import { stopLiveMeetingDescription } from "./liveMeetingDescription";
import type { MeetingHistory } from "../types/db";
import { config } from "./configService";
import { makeRecordingJob } from "./recordingJob";
import { captureLossDiagnostics } from "../utils/captureIncomplete";
import {
  dispatchNotesFinish,
  dispatchRecordingFinish,
} from "./dispatchNotesFinish";
import { stopMeetingProcessing } from "./meetingProcessingLifetime";
import { promises as fs } from "node:fs";
import { getMeetingTempDir } from "./tempFileService";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { VoiceConnection } from "@discordjs/voice";
import { startProcessingSnippet, stopRecordingCapture } from "../audio";
import { stopThinkingCueLoop } from "../audio/soundCues";
import { closeOutputFile } from "./audioPersistenceService";
import {
  deleteMeeting,
  getAllMeetings,
  restoreVoiceSessionNickname,
} from "../meetings";
import { getMeetingFinishRepository } from "../repositories/meetingFinishRepository";
import type { MeetingFinishRepository } from "../repositories/meetingFinishRepository";
import type { MeetingData } from "../types/meeting-data";
import type { SessionReservation } from "../types/meetingHistoryTransition";
import type { RecordingCaptureState } from "../types/recordingCheckpoint";
import {
  MEETING_END_REASONS,
  type MeetingEndReason,
} from "../types/meetingLifecycle";
import { LIFECYCLE } from "./lifecycleTiming";
import {
  completionSnapshot,
  resolveCompletionPolicy,
  stopCompletionClock,
} from "./meetingCompletionPolicyService";
import {
  confirmedLeaseExpiry,
  confirmSessionLease,
  holdsSessionLease,
  latestLeaseCap,
  releaseSessionLease,
  type MeetingLeaseService,
} from "./meetingLease";
import { setCaptureEndHandlers, type CaptureEndHandlers } from "./meetingStart";
import {
  checkpointCompletedTranscription,
  checkpointRecordingContext,
} from "./recordingContentService";
import { getRuntimeInstanceId } from "./runtimeInstanceService";
import { isShuttingDown } from "./shutdownSignal";
import { releaseCaptureProtection } from "./taskProtection";
import { ensureMeetingTempDir } from "./tempFileService";
import { dropVoiceLocally, leaveVoice } from "./voiceSession";
import { isEligible } from "./workerRegistry";

const MS_PER_SECOND = 1000;
/** A shutdown close still needs a capture-end write, a notes wake-up, the lease release, and the encoder end. */
const SHUTDOWN_AFTER_FLUSH_MS =
  2 * LIFECYCLE.leaseHeartbeatMs +
  LIFECYCLE.closeNotesWakeupMs +
  LIFECYCLE.closeEncoderMs;
const TIMED_OUT = Symbol("timed out");

function logPersistedCaptureEnd(
  meetingId: string,
  capture: RecordingCaptureState | undefined,
) {
  if (capture?.kind !== "complete" && capture?.kind !== "interrupted") return;
  const endedAt = Date.parse(capture.endedAt ?? "");
  const startedAt = Date.parse(capture.startedAt ?? "");
  const elapsed = endedAt - startedAt;
  console.info(
    "Recording capture end persisted " +
      JSON.stringify({
        meetingId,
        captureState: capture.kind,
        captureStartKnown: Boolean(capture.startedAt),
        captureWallMs:
          elapsed >= 0 && Number.isFinite(elapsed) ? elapsed : null,
      }),
  );
}

export type CloseCause = {
  endReason: MeetingEndReason;
  endTriggeredByUserId?: string;
  abnormal?: boolean;
  /** Set by shutdown: the epoch milliseconds by which the whole close must have ended. */
  deadlineMs?: number;
  /** An explicit stop's suppression write, which the lease release waits on for a short bound. */
  beforeRelease?: Promise<unknown>;
};
/** Resolves true once the normal loader has taken the meeting, which then owns ending its encoder. */
export type LocalFinishStarter = (
  meeting: MeetingData,
  claimOwner: string,
) => Promise<boolean>;
type CaptureDisposition = "complete" | "interrupted";
/** `lost`: another meeting took the server, so no decision is made here. */
type Disposition = CaptureDisposition | "lost";

/**
 * The completion policy snapshot and, when the snapshot settles it without the
 * transcript, the decision, so a retried finish cannot reverse a cancellation.
 * An undecided auto-recording is left to the normal loader's evaluation.
 */
function completionFields(
  meeting: MeetingData,
  disposition: Disposition,
): Pick<MeetingHistory, "completionPolicy" | "cancellationReason"> {
  const snapshot = completionSnapshot(meeting);
  if (!snapshot) return {};
  if (disposition === "lost") return { completionPolicy: snapshot };
  const resolved = resolveCompletionPolicy(
    snapshot,
    disposition === "interrupted",
  );
  const decision = resolved === "unknown" ? "undecided" : resolved;
  return {
    completionPolicy: { ...snapshot, decision },
    ...(decision === "cancel"
      ? { cancellationReason: meeting.cancellationReason }
      : {}),
  };
}

const ABNORMAL_END: CloseCause = {
  endReason: MEETING_END_REASONS.UNKNOWN,
  abnormal: true,
};
const CAP_END: CloseCause = { endReason: MEETING_END_REASONS.TIMEOUT };

function closeDisposition(lost: boolean, interrupted: boolean): Disposition {
  return lost ? "lost" : interrupted ? "interrupted" : "complete";
}

/** A shutdown deadline leaves time for one write; otherwise retry the bounded count. */
function captureEndAttempts(cause: CloseCause): number {
  return cause.deadlineMs === undefined ? LIFECYCLE.closeWriteAttempts : 1;
}

export type MeetingCloseDeps = {
  lease: Pick<
    MeetingLeaseService,
    | "confirmSessionLease"
    | "releaseSessionLease"
    | "latestLeaseCap"
    | "holdsSessionLease"
    | "confirmedLeaseExpiry"
  >;
  finish: Pick<MeetingFinishRepository, "recordCaptureEnd">;
  /** Detaches receivers and records the capture state for the disposition. */
  stopCapture(meeting: MeetingData, disposition: CaptureDisposition): void;
  leaveVoice(connection: VoiceConnection): void;
  dropVoiceLocally(connection: VoiceConnection): void;
  restoreNickname(meeting: MeetingData, signal: AbortSignal): Promise<unknown>;
  /** Publishes remaining pieces and the final context; false when not all of it landed. */
  flushCapture(meeting: MeetingData): Promise<boolean>;
  /** What the local finish reads from this process: the chat log file and the last snippets. */
  prepareLocalFinish(meeting: MeetingData): Promise<void>;
  /**
   * Stops the checkpoint publisher for good before the server is freed, and on
   * a lost lease also aborts the capture signal so in-flight transcription stops.
   */
  retireCapture(meeting: MeetingData, ownershipLost: boolean): void;
  dropMeeting(meeting: MeetingData): void;
  liveMeetings(): MeetingData[];
  releaseCaptureProtection(): void;
  isEligible(): boolean;
  isShuttingDown(): boolean;
  instanceId(): string;
  localFinishStarter(): LocalFinishStarter;
  /** Ends the meeting's audio encoder, for a close whose meeting no local finish loads. */
  endEncoder(meeting: MeetingData): Promise<unknown>;
  nowMs(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
};

/**
 * `uncertain`: the confirmation failed after this worker's own lease ran out,
 * so another meeting may hold the server and a voice leave could pull it out.
 */
type Ownership = "held" | "lost" | "uncertain";

export function createMeetingClose(deps: MeetingCloseDeps) {
  const closing = new WeakMap<MeetingData, Promise<void>>();
  const nowSeconds = () => Math.floor(deps.nowMs() / MS_PER_SECOND);

  async function within<T>(
    work: Promise<T>,
    ms: number,
  ): Promise<T | typeof TIMED_OUT> {
    const cancel = new AbortController();
    try {
      return await Promise.race([
        work,
        deps.sleep(ms, cancel.signal).then((): typeof TIMED_OUT => TIMED_OUT),
      ]);
    } finally {
      cancel.abort();
    }
  }

  /** One failed step never stops the steps after it. */
  async function attempt(
    meeting: MeetingData,
    step: string,
    action: () => unknown,
  ) {
    try {
      await action();
    } catch (error) {
      console.warn("Meeting close step failed", {
        meetingId: meeting.meetingId,
        step,
        error,
      });
    }
  }

  /** A confirmation error is unknown, not lost, while this worker's last confirmed lease is still current. */
  async function confirmOwnership(
    reservation: SessionReservation,
  ): Promise<Ownership> {
    try {
      // A capped lease closes normally: nobody else took the server.
      return (await deps.lease.confirmSessionLease(reservation)) === "lost"
        ? "lost"
        : "held";
    } catch (error) {
      console.warn("Meeting close could not confirm its lease", {
        meetingId: reservation.meetingId,
        error,
      });
      const confirmedUntil = deps.lease.confirmedLeaseExpiry(reservation);
      return confirmedUntil !== undefined && confirmedUntil >= nowSeconds()
        ? "held"
        : "uncertain";
    }
  }

  async function stopReceiving(
    meeting: MeetingData,
    cause: CloseCause,
    disposition: CaptureDisposition,
  ) {
    if (meeting.timeoutTimer) clearTimeout(meeting.timeoutTimer);
    meeting.timeoutTimer = undefined;
    meeting.endReason = cause.endReason;
    meeting.endTriggeredByUserId = cause.endTriggeredByUserId;
    meeting.endTime = new Date(deps.nowMs());
    await attempt(meeting, "stop-capture", () =>
      deps.stopCapture(meeting, disposition),
    );
  }

  async function departVoice(meeting: MeetingData, ownership: Ownership) {
    // A change still queued must not land after the lease is released; the restore covers one already sent.
    meeting.botNicknameChange?.abort();
    if (ownership !== "held") {
      await attempt(meeting, "drop-voice", () =>
        deps.dropVoiceLocally(meeting.connection),
      );
      return;
    }
    await attempt(meeting, "leave-voice", () =>
      deps.leaveVoice(meeting.connection),
    );
    await attempt(meeting, "restore-nickname", async () => {
      // Aborted on give-up so a restore still queued cannot land after the lease is released.
      const giveUp = new AbortController();
      const restored = await within(
        deps.restoreNickname(meeting, giveUp.signal),
        LIFECYCLE.closeNicknameMs,
      );
      if (restored !== TIMED_OUT) return;
      giveUp.abort();
      console.warn("Meeting close nickname restore timed out", {
        meetingId: meeting.meetingId,
      });
    });
  }

  /** Shorter while shutting down, and never past what the shutdown deadline leaves after it. */
  function flushBoundMs(deadlineMs: number | undefined): number {
    if (!deps.isShuttingDown() && deadlineMs === undefined)
      return LIFECYCLE.closeFlushMs;
    if (deadlineMs === undefined) return LIFECYCLE.shutdownFlushMs;
    return Math.max(
      0,
      Math.min(
        LIFECYCLE.shutdownFlushMs,
        deadlineMs - deps.nowMs() - SHUTDOWN_AFTER_FLUSH_MS,
      ),
    );
  }

  /** True only when every remaining piece and the final context landed. */
  async function flush(
    meeting: MeetingData,
    deadlineMs: number | undefined,
  ): Promise<boolean> {
    try {
      const flushed = await within(
        deps.flushCapture(meeting),
        flushBoundMs(deadlineMs),
      );
      if (flushed === true) return true;
      console.warn("Meeting close flush did not complete", {
        meetingId: meeting.meetingId,
        timedOut: flushed === TIMED_OUT,
      });
    } catch (error) {
      console.warn("Meeting close flush failed", {
        meetingId: meeting.meetingId,
        error,
      });
    }
    return false;
  }

  /**
   * Without a local finish the meeting is finished from the checkpoint alone,
   * which lacks what the flush did not save, so the capture did not end complete.
   */
  function unsavedTail(meeting: MeetingData) {
    const state = meeting.recordingCaptureState;
    if (state?.kind !== "complete") return;
    meeting.recordingCaptureState = {
      kind: "interrupted",
      startedAt: state.startedAt,
      endedAt: state.endedAt,
      detectedAt: new Date(deps.nowMs()).toISOString(),
    };
  }

  /** Captured duration as the final save computes it, so the weekly limit counts it now. */
  function captureEndPatch(meeting: MeetingData, disposition: Disposition) {
    const endedAt = meeting.endTime?.getTime() ?? deps.nowMs();
    const policy = completionFields(meeting, disposition);
    const recordingJob =
      config.storage.notesFinishFunction &&
      meeting.finalAudioCheckpoint &&
      policy.completionPolicy?.decision === "proceed"
        ? makeRecordingJob(
            meeting.finalAudioCheckpoint,
            [],
            config.storage.finishWorkerVersions?.renderer,
          )
        : undefined;
    return {
      ...(recordingJob ? { recordingJob } : {}),
      capture: meeting.recordingCaptureState,
      ...(meeting.participants
        ? { participants: Array.from(meeting.participants.values()) }
        : {}),
      audioLoss: captureLossDiagnostics(meeting.audioData),
      endReason: meeting.endReason,
      endTriggeredByUserId: meeting.endTriggeredByUserId,
      duration: Math.floor(
        (endedAt - meeting.startTime.getTime()) / MS_PER_SECOND,
      ),
      ...policy,
    };
  }

  /**
   * True only when the row is known to be written; an unknown outcome is
   * retried, except under a shutdown deadline, where the finisher adopts a
   * row left live once its grace passes.
   */
  async function recordCaptureEnd(
    meeting: MeetingData,
    reservation: SessionReservation,
    claimOwner: string | undefined,
    patch: ReturnType<typeof captureEndPatch>,
    attempts: number,
  ): Promise<boolean> {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const written = await within(
          deps.finish.recordCaptureEnd({
            reservation,
            patch,
            claimOwner,
            now: nowSeconds(),
          }),
          LIFECYCLE.leaseHeartbeatMs,
        );
        if (written === true) {
          logPersistedCaptureEnd(meeting.meetingId, patch.capture);
          return true;
        }
        if (written === false) {
          console.warn("Meeting close found its history row no longer live", {
            meetingId: meeting.meetingId,
          });
          return false;
        }
      } catch (error) {
        console.warn("Meeting close could not write the capture end", {
          meetingId: meeting.meetingId,
          attempt,
          error,
        });
      }
    }
    console.error("Meeting close gave up writing the capture end", {
      meetingId: meeting.meetingId,
    });
    return false;
  }

  async function free(
    meeting: MeetingData,
    reservation: SessionReservation,
    lost: boolean,
    beforeRelease: Promise<unknown> | undefined,
  ) {
    await attempt(meeting, "retire-capture", () =>
      deps.retireCapture(meeting, lost),
    );
    if (!lost) {
      if (beforeRelease)
        await attempt(meeting, "await-suppression", () =>
          within(beforeRelease, LIFECYCLE.closeSuppressionWaitMs),
        );
      try {
        await deps.lease.releaseSessionLease(reservation);
      } catch (error) {
        console.warn("Meeting close could not release its lease", {
          meetingId: meeting.meetingId,
          error,
        });
      }
    }
    deps.dropMeeting(meeting);
    if (
      meeting.sessionMode !== "tts_only" &&
      deps.lease.latestLeaseCap(nowSeconds()) === undefined
    )
      deps.releaseCaptureProtection();
  }

  async function startLocalFinish(meeting: MeetingData, claimOwner: string) {
    try {
      await deps.prepareLocalFinish(meeting);
    } catch (error) {
      console.warn("Local finish preparation failed", {
        meetingId: meeting.meetingId,
        error,
      });
    }
    void Promise.resolve()
      .then(() => deps.localFinishStarter()(meeting, claimOwner))
      .catch((error: unknown) => {
        console.error("Local meeting finish failed to start", {
          meetingId: meeting.meetingId,
          error,
        });
        return false;
      })
      .then((loaded) => (loaded ? undefined : endEncoder(meeting)));
  }

  /** Bounded, so an encoder that never exits cannot hold close or leak an unbounded wait. */
  async function endEncoder(meeting: MeetingData) {
    await attempt(meeting, "end-encoder", async () => {
      const ended = await within(
        deps.endEncoder(meeting),
        LIFECYCLE.closeEncoderMs,
      );
      if (ended === TIMED_OUT)
        console.warn("Meeting close encoder end timed out", {
          meetingId: meeting.meetingId,
        });
    });
  }

  /** The claim owner a local finish would run under, when this worker may finish here. */
  function localFinishOwner(lost: boolean): string | undefined {
    return !lost && deps.isEligible() && !deps.isShuttingDown()
      ? `${deps.instanceId()}:${randomUUID()}`
      : undefined;
  }

  async function prepareHandoff(
    meeting: MeetingData,
    cause: CloseCause,
    lost: boolean,
  ) {
    const previewEdit = meeting.liveDescriptionEdit;
    if (previewEdit)
      await within(previewEdit, LIFECYCLE.liveDescriptionEditMs).catch(
        () => undefined,
      );
    if (config.storage.notesFinishFunction && meeting.processingMessageShown)
      await within(
        meeting.processingMessageShown,
        LIFECYCLE.processingMessageWaitMs,
      ).catch(() => undefined);
    const flushed = !lost && (await flush(meeting, cause.deadlineMs));
    if (
      flushed &&
      meeting.recordingCapture &&
      !meeting.recordingPreservationFailure
    )
      meeting.finalAudioCheckpoint = meeting.recordingCheckpoint;
    const owner = config.storage.notesFinishFunction
      ? undefined
      : localFinishOwner(lost);
    // The completion decision still follows how the capture was ended.
    if (!lost && !flushed && !owner) unsavedTail(meeting);
    return owner;
  }

  async function notifyFinishWorkers(
    meeting: MeetingData,
    reservation: Extract<SessionReservation, { sessionMode: "meeting" }>,
    recordingJob: MeetingHistory["recordingJob"],
  ) {
    // The processing row is durable, so the scanner can repair a missed wake-up.
    const key = { ...reservation.historyKey, meetingId: meeting.meetingId };
    const wakeups = [
      dispatchNotesFinish({
        ...key,
        finishWorkerVersions: config.storage.finishWorkerVersions,
      }),
    ];
    if (recordingJob?.rendererVersion)
      wakeups.push(dispatchRecordingFinish({ ...key, recordingJob }));
    const notified = await within(
      Promise.allSettled(wakeups),
      LIFECYCLE.closeNotesWakeupMs,
    );
    if (
      notified === TIMED_OUT ||
      notified.some((result) => result.status === "rejected")
    )
      console.warn("Checkpoint finish wake-up deferred to the finisher scan");
  }

  /**
   * A lost lease saves nothing more: saving a checkpoint needs the lease, so
   * unsaved pieces are dropped and the row records an interrupted capture.
   */
  async function run(
    meeting: MeetingData,
    reservation: SessionReservation,
    cause: CloseCause,
  ) {
    let lost = false;
    let claimOwner: string | undefined;
    let handedOff = false;
    try {
      const ownership = await confirmOwnership(reservation);
      lost = ownership === "lost";
      const interrupted = lost || cause.abnormal === true;
      const disposition = closeDisposition(lost, interrupted);
      await stopReceiving(
        meeting,
        lost ? ABNORMAL_END : cause,
        interrupted ? "interrupted" : "complete",
      );
      await departVoice(meeting, ownership);
      if (reservation.sessionMode !== "meeting") return;
      const owner = await prepareHandoff(meeting, cause, lost);
      const attempts = captureEndAttempts(cause);
      const patch = captureEndPatch(meeting, disposition);
      if (
        await recordCaptureEnd(meeting, reservation, owner, patch, attempts)
      ) {
        claimOwner = owner;
        handedOff = Boolean(config.storage.notesFinishFunction);
        // A draining task may stop as soon as free() releases protection.
        if (handedOff)
          await notifyFinishWorkers(meeting, reservation, patch.recordingJob);
      }
    } finally {
      await free(meeting, reservation, lost, cause.beforeRelease);
      // Without a local finish nothing else would end the encoder this capture spawned.
      if (!claimOwner && reservation.sessionMode === "meeting")
        await endEncoder(meeting);
    }
    if (handedOff) {
      await stopMeetingProcessing(meeting);
      await fs.rm(getMeetingTempDir(meeting), { recursive: true, force: true });
    }
    if (claimOwner) await startLocalFinish(meeting, claimOwner);
  }

  /** A capture whose lease this worker no longer holds, or that a failed start is already disposing, is not this module's to close. */
  function owned(
    meeting: MeetingData,
  ): meeting is MeetingData & { reservation: SessionReservation } {
    return Boolean(
      meeting.reservation &&
      deps.lease.holdsSessionLease(meeting.reservation) &&
      !meeting.finishing,
    );
  }

  /** Same promise for every caller of the same meeting. */
  function closeMeeting(meeting: MeetingData, cause: CloseCause) {
    const existing = closing.get(meeting);
    if (existing) return existing;
    if (!owned(meeting)) {
      console.warn("Meeting close refused a meeting it does not hold", {
        meetingId: meeting.meetingId,
        finishing: meeting.finishing,
      });
      return Promise.resolve();
    }
    // Before the first await, so a trigger arriving while the lease is confirmed sees it.
    meeting.finishing = true;
    stopLiveMeetingDescription(meeting);
    const closed = run(meeting, meeting.reservation, cause).catch((error) => {
      console.error("Meeting close failed", {
        meetingId: meeting.meetingId,
        error,
      });
    });
    closing.set(meeting, closed);
    return closed;
  }

  /** Never rejects; returns once every capture closed or the shutdown budget is nearly spent. */
  async function closeAllCaptures(cause: CloseCause): Promise<void> {
    const closes = Promise.allSettled(
      deps
        .liveMeetings()
        .filter((meeting) => closing.has(meeting) || owned(meeting))
        .map((meeting) => closeMeeting(meeting, cause)),
    );
    await within(
      closes,
      LIFECYCLE.shutdownBudgetMs - LIFECYCLE.shutdownReserveMs,
    ).catch(() => undefined);
  }

  /**
   * Before the start has built the meeting there is nothing to close; renewal
   * has stopped, so the meeting's next close confirms the loss and takes the lost path.
   */
  function closeFromLease(cause: CloseCause): CaptureEndHandlers["onLost"] {
    return ({ meeting, reservation }) => {
      if (meeting) void closeMeeting(meeting, cause);
      else
        console.warn("Capture end arrived before the meeting was built", {
          meetingId: reservation.meetingId,
        });
    };
  }

  return {
    closeMeeting,
    closeAllCaptures,
    captureEndHandlers: {
      onLost: closeFromLease(ABNORMAL_END),
      onCapReached: closeFromLease(CAP_END),
    } satisfies CaptureEndHandlers,
  };
}

let localFinishStarter: LocalFinishStarter = async (meeting) => {
  console.warn("No local finish starter is registered", {
    meetingId: meeting.meetingId,
  });
  return false;
};

/** The finisher registers how a closed meeting with this worker's claim is finished. */
export function setLocalFinishStarter(start: LocalFinishStarter): void {
  localFinishStarter = start;
}

export function stopCapture(
  meeting: MeetingData,
  disposition: CaptureDisposition,
) {
  if (meeting.sessionMode === "tts_only") {
    meeting.ttsQueue?.stopAndClear();
    return;
  }
  stopRecordingCapture(meeting, disposition);
  stopThinkingCueLoop(meeting);
  stopCompletionClock(meeting);
}

export async function flushCapture(meeting: MeetingData): Promise<boolean> {
  if (config.storage.notesFinishFunction) await meeting.recordingContentTask;
  const contextAccepted = checkpointRecordingContext(meeting);
  checkpointCompletedTranscription(meeting);
  const finished = meeting.recordingCapture
    ? await meeting.recordingCapture.finish()
    : true;
  // A fenced capture finishes at once; its failure's save appends the pending pieces and the coverage.
  const preserved = await (meeting.recordingPreservationTask ?? finished);
  return preserved && (!config.storage.notesFinishFunction || contextAccepted);
}

/** Hands still-open snippets to transcription, so the last seconds before the stop reach the notes. */
export async function prepareLocalFinish(meeting: MeetingData): Promise<void> {
  try {
    await ensureMeetingTempDir(meeting);
  } catch (error) {
    // Each snippet then reports its own failure; skipping them would drop the last seconds silently.
    console.warn("Local finish could not create the meeting temp directory", {
      meetingId: meeting.meetingId,
      error,
    });
  }
  for (const snippet of meeting.audioData.currentSnippets.values())
    startProcessingSnippet(meeting, snippet.userId);
}

/** Publication needs the lease, so after close nothing may publish, retry or report a failure. */
export function retireCapture(meeting: MeetingData, ownershipLost: boolean) {
  meeting.recordingCapture?.retire();
  meeting.recordingCapture = undefined;
  if (ownershipLost)
    meeting.abortOwnership?.(
      new Error("Meeting lease lost to another meeting"),
    );
}

/** The capture is over here: readers of `finished` and `isFinished` see it ended. */
export function dropMeeting(meeting: MeetingData) {
  meeting.finished = true;
  meeting.setFinished();
  deleteMeeting(meeting);
}

let processClose: ReturnType<typeof createMeetingClose> | undefined;
function close() {
  processClose ??= createMeetingClose({
    lease: {
      confirmSessionLease,
      releaseSessionLease,
      latestLeaseCap,
      holdsSessionLease,
      confirmedLeaseExpiry,
    },
    finish: getMeetingFinishRepository(),
    stopCapture,
    leaveVoice,
    dropVoiceLocally,
    restoreNickname: restoreVoiceSessionNickname,
    flushCapture,
    prepareLocalFinish,
    retireCapture,
    dropMeeting,
    liveMeetings: getAllMeetings,
    releaseCaptureProtection,
    isEligible,
    isShuttingDown,
    instanceId: getRuntimeInstanceId,
    localFinishStarter: () => localFinishStarter,
    endEncoder: closeOutputFile,
    nowMs: Date.now,
    sleep: (ms, signal) =>
      sleep(ms, undefined, { signal, ref: false }).catch(() => undefined),
  });
  return processClose;
}

/**
 * Ends a meeting's capture and always frees the server: confirm the lease,
 * leave voice, flush, write `processing` with this worker's finish claim,
 * then release the lease and drop the meeting. Same promise for every caller.
 */
export function closeMeeting(
  meeting: MeetingData,
  cause: CloseCause,
): Promise<void> {
  return close().closeMeeting(meeting, cause);
}

/** Closes every live capture in this process for shutdown. Never rejects. */
export function closeAllCaptures(cause: CloseCause): Promise<void> {
  return close().closeAllCaptures(cause);
}

setCaptureEndHandlers({
  onLost: (event) => close().captureEndHandlers.onLost(event),
  onCapReached: (event) => close().captureEndHandlers.onCapReached(event),
});
