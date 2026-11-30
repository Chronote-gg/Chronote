import { emitMetric, LIFECYCLE_METRICS } from "../lifecycleMetrics";
import { promises as fs } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import type {
  FinishClaim,
  FinishState,
  MeetingFinishRepository,
} from "../repositories/meetingFinishRepository";
import { getMeetingFinishRepository } from "../repositories/meetingFinishRepository";
import {
  buildAutoRecordCancelledEmbed,
  type SummaryUpgradeOffer,
} from "../embed";
import type { MeetingHistory } from "../types/db";
import { withoutSupersededCanonicalFields } from "../types/meetingCanonicalContent";
import type { DeliveryResult } from "../types/meetingDelivery";
import { MEETING_STATUS, type MeetingStatus } from "../types/meetingLifecycle";
import type { MeetingProcessingOutcome } from "../types/meetingProcessing";
import type { NotesDeliveryTiming } from "../types/meetingNotesTiming";
import {
  deliversRetriedNotes,
  publicationSnapshot,
  releasedHold,
  releasedHoldFields,
  unpublishedLifecycleDelivery,
} from "../types/meetingPublication";
import {
  MEETING_DELIVERY_FAILED_LOG,
  MEETING_FINISH_FAILED_LOG,
  meetingDeliveries,
  meetingFinishes,
  meetingFinishRetries,
} from "../metrics";
import { renderChatEntryLine } from "../utils/chatLog";
import { resolveHistoryActorId } from "../utils/meetingLifecycle";
import { PROCESSING_FAILED_NOTICE } from "../utils/meetingProcessing";
import { captureEvent } from "./analyticsService";
import { config } from "./configService";
import {
  createDiscordMessageTransport,
  DiscordMessageHttpError,
} from "./discordMessageEditor";
import { LIFECYCLE } from "./lifecycleTiming";
import {
  classifyDeliveryError,
  DELIVERY_DONE,
  deliverMeeting,
  deliverNotice,
  renderMeetingDelivery,
  type DeliveryOutcome,
  type DeliveryTransport,
  type RestMessage,
} from "./meetingDelivery";
import {
  defaultFinishFollowOns,
  meetingArtifactFolder,
  runFollowOns,
  uploadRecording,
  type FinishFollowOns,
  type FollowOnAttempt,
} from "./meetingFinishFollowOns";
import { type FinishInput, withoutSavedAudio } from "./meetingFinishInput";
import {
  MS_PER_SECOND,
  failedProcessing,
  processingOutcome,
  withoutSummaryOutcome,
  terminalPatch,
  withRowDecision,
} from "./meetingFinishTerminal";
import {
  ensureMeetingNotes,
  ensureMeetingSummaries,
} from "./meetingNotesService";
import { uploadVerifiedObjectToS3 } from "./storageService";
import { claimSummaryUpgrade } from "./summaryUpgradeService";

const TERMINAL_STATUSES: readonly MeetingStatus[] = [
  MEETING_STATUS.COMPLETE,
  MEETING_STATUS.INTERRUPTED,
  MEETING_STATUS.CANCELLED,
  MEETING_STATUS.FAILED,
];
// A canonical edit landing between the refresh and the write is retried this often in all.
const TERMINAL_SAVE_ATTEMPTS = 3;
const ACKNOWLEDGED_SUMMARY: DeliveryResult = {
  outcome: "complete",
  intended: 1,
  sent: 1,
  errors: [],
};

/** Delivery plus deleting the auto-record notices a cancellation removes. */
export type FinishTransport = DeliveryTransport &
  Pick<ReturnType<typeof createDiscordMessageTransport>, "deleteNotesMessage">;

export type MeetingFinishDeps = {
  repository: Pick<
    MeetingFinishRepository,
    "renew" | "save" | "releaseDone" | "releaseForRetry"
  >;
  transport: FinishTransport;
  upload: typeof uploadVerifiedObjectToS3;
  notes: typeof ensureMeetingNotes;
  summaries: typeof ensureMeetingSummaries;
  claimUpgrade(
    history: MeetingHistory,
  ): Promise<SummaryUpgradeOffer | undefined>;
  followOns: FinishFollowOns;
  nowMs(): number;
  /** Waits `delayMs`; rejects when `signal` aborts. */
  pause(delayMs: number, signal: AbortSignal): Promise<void>;
  /** Runs `run` once after `delayMs` and returns a function that cancels it. */
  schedule(run: () => Promise<void>, delayMs: number): () => void;
};

export type FinishOptions = {
  deliver?: boolean;
  /** Stops the attempt like a lost claim: no retry is scheduled and the claim stays as it is. */
  signal?: AbortSignal;
};
type Load = (signal: AbortSignal) => Promise<FinishInput>;
type RetrySchedule = Parameters<MeetingFinishRepository["releaseForRetry"]>[1];

class FinishClaimLost extends Error {
  constructor() {
    super("Meeting finish claim was lost");
    this.name = "FinishClaimLost";
  }
}

/** One in-attempt retry outlasts a short provider blip without rerunning notes. */
export const SUMMARY_RETRY_DELAY_MS = 2000;
export const SUMMARY_DROPPED_LOG =
  "Meeting summary failed; finishing with notes and no summary";

/** Epoch seconds of the next process attempt, or undefined when this failure is final. */
export function nextFinishRetry(
  attempts: number,
  now: number,
): number | undefined {
  const delay = LIFECYCLE.finishBackoffSeconds.at(attempts);
  return delay === undefined ? undefined : now + delay;
}

/**
 * Epoch seconds of the next delivery attempt, or undefined once delivery has
 * been failing for the give-up period. The last attempt lands exactly on it.
 */
export function nextDeliveryRetry(
  state: Pick<FinishState, "attempts" | "deliverSince">,
  now: number,
): number | undefined {
  const since = state.deliverSince ?? now;
  const giveUpAt = since + LIFECYCLE.deliveryGiveUpSeconds;
  if (now >= giveUpAt) return undefined;
  const delay =
    LIFECYCLE.deliveryBackoffSeconds.at(state.attempts) ??
    LIFECYCLE.deliveryHourlySeconds;
  return Math.min(now + delay, giveUpAt);
}

function notesDeliveryPath(
  source: FinishInput["source"],
  retried: boolean,
): NotesDeliveryTiming["path"] {
  if (retried) return "processing_retry";
  return source === "normal" ? "live" : "recovery";
}

const isTerminal = (status: MeetingStatus | undefined) =>
  status !== undefined && TERMINAL_STATUSES.includes(status);

/** A recovery value the old runtime left, which reads as a publication still under way. */
const leftoverRecovery = (row: MeetingHistory) =>
  row.recovery !== undefined && row.recovery.disposition !== "done";

/** Delivery is finished when it completed or was recorded as failed. */
const deliverySettled = (row: MeetingHistory) =>
  row.recovery?.disposition === "done" ||
  row.delivery?.notes?.outcome === "failed";

function cancelledMessage(
  history: MeetingHistory,
  input: FinishInput | undefined,
): RestMessage {
  const embed = buildAutoRecordCancelledEmbed({
    startTriggeredByUserId: history.startTriggeredByUserId,
    autoRecordRule: history.autoRecordRule,
    cancellationReason: history.cancellationReason,
    endReason: history.endReason,
    voiceChannelName: input?.notesInput.voiceChannel.name || undefined,
  });
  return {
    embeds: [{ ...embed.toJSON() }],
    components: [],
    allowed_mentions: { parse: [] },
  };
}

function failedDeliveryError(error: unknown): DeliveryResult["errors"][number] {
  return error instanceof DiscordMessageHttpError
    ? { status: error.status, code: error.discordCode }
    : {};
}

/**
 * The notes chunk count, or undefined when rendering fails, so a give-up or a
 * delivered event never depends on the renderer that may be what failed.
 */
function renderedNotesCount(row: MeetingHistory): number | undefined {
  try {
    return renderMeetingDelivery(row).notes.length;
  } catch {
    return undefined;
  }
}

function logContext(row: MeetingHistory) {
  return { guildId: row.guildId, meetingId: row.meetingId };
}

/** One finish attempt: the claim, the latest acknowledged row and the attempt's signal. */
type Attempt = {
  claim: FinishClaim;
  row: MeetingHistory;
  controller: AbortController;
  signal: AbortSignal;
  options: FinishOptions;
  /** Delivery had already settled when this attempt claimed the row. */
  settledAtClaim: boolean;
  source: FinishInput["source"];
  load: Load;
  /**
   * Local directories every exit removes: a recovery mix, or the normal
   * loader's capture folder, which only the closing worker's first attempt
   * reads. Every later attempt loads through the recovery loader from the
   * saved checkpoint, so a retry uploads the recording first and a folder
   * whose recording is still unsaved is kept (`keepLocal`).
   */
  localDirectories: string[];
  /** The normal loader's input, whose mix may hold a tail the checkpoint never saved. */
  normalInput?: FinishInput;
  /** Set once that mix is known to be the only copy, so its folder is left for the sweep. */
  keepLocal: boolean;
  /** The content revision the input reflects; acknowledged edits past it are kept. */
  contentBaseline: number;
  /** The row retried notes are delivered from, while this attempt renders every message itself. */
  retriedFrom?: MeetingHistory;
};

export function createMeetingFinisher(deps: MeetingFinishDeps) {
  const nowSeconds = () => Math.floor(deps.nowMs() / MS_PER_SECOND);

  async function load(a: Attempt) {
    a.signal.throwIfAborted();
    const input = await a.load(a.signal);
    if (input.localDirectory) a.localDirectories.push(input.localDirectory);
    if (input.source === "normal") a.normalInput = input;
    return input;
  }

  /**
   * A cancellation close recorded needs nothing the saved artifacts hold, so
   * an unreadable checkpoint must not turn it into a failed meeting: the row
   * alone finishes it. Any other decision retries the failed load as before.
   */
  async function loadToProcess(a: Attempt) {
    try {
      return await load(a);
    } catch (error) {
      if (a.signal.aborted || a.row.completionPolicy?.decision !== "cancel")
        throw error;
      console.warn("Meeting input unavailable, finishing the cancellation", {
        ...logContext(a.row),
        error,
      });
      return withoutSavedAudio(a.row, a.signal);
    }
  }

  function lost(a: Attempt): never {
    a.controller.abort(new FinishClaimLost());
    throw new FinishClaimLost();
  }

  /** Every write goes through the claim; a refused write means another worker owns the meeting. */
  async function save(
    a: Attempt,
    patch: Partial<MeetingHistory>,
    expectedStatus?: MeetingStatus,
  ) {
    a.signal.throwIfAborted();
    const saved = await deps.repository.save(
      a.claim,
      patch,
      nowSeconds(),
      expectedStatus,
    );
    if (!saved) lost(a);
    a.row = saved;
    return saved;
  }

  /**
   * Delivery saves. The save that completes or gives up delivery also releases
   * a correction held while delivery ran, computed from the latest acknowledged
   * row and refused if a correction landed since, so the next attempt recomputes
   * it rather than overwriting the newer request.
   */
  async function saveDelivery(a: Attempt, patch: Partial<MeetingHistory>) {
    a.signal.throwIfAborted();
    const settling =
      patch.recovery !== undefined ||
      patch.delivery?.notes?.outcome === "failed";
    const saved = await deps.repository.save(
      a.claim,
      {
        ...patch,
        ...(settling
          ? releasedHold(a.row, patch, a.retriedFrom, nowSeconds())
          : {}),
      },
      nowSeconds(),
      undefined,
      settling ? { updateDelivery: a.row.updateDelivery } : undefined,
    );
    if (saved) a.row = saved;
    return saved;
  }

  async function uploadChat(a: Attempt, input: FinishInput) {
    if (!input.chatEntries || a.row.chatS3Key) return undefined;
    const folder = meetingArtifactFolder(a.row);
    const text = await deps.upload(
      `${folder}chat.txt`,
      input.chatEntries
        .map((entry) =>
          renderChatEntryLine(entry, { includeAttachmentUrls: true }),
        )
        .join("\n"),
      "text/plain; charset=utf-8",
      { signal: a.signal },
    );
    // Entries are stored in their own shape, as today's chat.json is.
    const json = await deps.upload(
      `${folder}chat.json`,
      JSON.stringify(input.chatEntries, null, 2),
      "application/json",
      { signal: a.signal },
    );
    if (!text || !json)
      throw new Error("Meeting chat log upload was not stored");
    return json.key;
  }

  async function uploadTranscript(a: Attempt, input: FinishInput) {
    if (!input.transcriptUpload || a.row.transcriptS3Key) return undefined;
    const { key, body } = input.transcriptUpload;
    const stored = await deps.upload(key, body, "application/json", {
      signal: a.signal,
    });
    if (!stored) throw new Error("Meeting transcript upload was not stored");
    return stored.key;
  }

  /**
   * Step 1. The chat log goes first and is recorded at once: only the normal
   * loader has the entries, so a transcript failure must not lose them.
   */
  async function uploadInputs(a: Attempt, input: FinishInput) {
    const chatS3Key = await uploadChat(a, input);
    if (chatS3Key) await save(a, { chatS3Key });
    const transcriptS3Key = await uploadTranscript(a, input);
    if (transcriptS3Key) await save(a, { transcriptS3Key });
  }

  /** Resolves true when the summary was dropped after its retry. */
  async function generate(a: Attempt, input: FinishInput): Promise<boolean> {
    if (input.cancel) return false;
    const notes = await deps.notes(input.notesInput);
    a.signal.throwIfAborted();
    await deps.summaries(input.notesInput, notes);
    a.signal.throwIfAborted();
    // Generation reports failure as an outcome rather than throwing. A failed
    // transcription or notes outcome is retried, never saved as terminal. A
    // failed summary is retried once here, then kept as recorded: an attempt
    // retry would rerun notes too, and giving up would cost the notes, while
    // the portal can retry the summary alone.
    const { summary, ...required } = processingOutcome(input);
    if (Object.values(required).includes("failed"))
      throw new Error("Meeting transcription or notes failed");
    if (summary !== "failed") return false;
    await deps.pause(SUMMARY_RETRY_DELAY_MS, a.signal);
    await deps.summaries(withoutSummaryOutcome(input.notesInput), notes);
    a.signal.throwIfAborted();
    return processingOutcome(input).summary === "failed";
  }

  /**
   * Keeps every canonical edit acknowledged since the input was loaded: the
   * row is refreshed through the claim, the fields such an edit superseded are
   * dropped, and the write is refused if another edit lands in between. The
   * repository reports every refusal alike, so the next refresh decides: a
   * refused refresh is a lost claim, a row no longer processing is a lost
   * claim as before, and anything else is a moved revision, retried. The last
   * refusal is decided the same way before it is reported as changing content.
   */
  async function saveTerminal(a: Attempt, input: FinishInput) {
    for (let attempt = 1; ; attempt += 1) {
      const fresh = await save(a, {});
      if (fresh.status !== MEETING_STATUS.PROCESSING) lost(a);
      // Only reached once the refresh after the last refusal kept the claim.
      if (attempt > TERMINAL_SAVE_ATTEMPTS)
        throw new Error("Meeting content kept changing during the final save");
      const now = nowSeconds();
      const patch = terminalPatch(fresh, input, a.claim.owner, now);
      a.signal.throwIfAborted();
      const saved = await deps.repository.save(
        a.claim,
        withoutSupersededCanonicalFields(fresh, patch, a.contentBaseline),
        now,
        MEETING_STATUS.PROCESSING,
        { contentRevision: fresh.contentRevision },
      );
      if (saved) {
        a.row = saved;
        meetingFinishes.inc({ outcome: patch.status });
        return;
      }
    }
  }

  async function saveFailed(a: Attempt, processing?: MeetingProcessingOutcome) {
    await save(
      a,
      {
        status: MEETING_STATUS.FAILED,
        processing,
        updatedAt: new Date(deps.nowMs()).toISOString(),
      },
      MEETING_STATUS.PROCESSING,
    );
    meetingFinishes.inc({ outcome: MEETING_STATUS.FAILED });
  }

  /**
   * Keeps the normal folder when its mix never reached storage: a close whose
   * final flush failed leaves a tail only that mix holds, and every later
   * attempt loads from the checkpoint.
   */
  function keepUnsavedRecording(a: Attempt) {
    if (
      !(a.normalInput?.recordingPath || a.normalInput?.recordingReady) ||
      a.row.audioS3Key ||
      a.keepLocal
    )
      return;
    a.keepLocal = true;
    console.warn(
      "Meeting local folder kept for an unsaved recording",
      logContext(a.row),
    );
  }

  async function releaseDone(a: Attempt) {
    await deps.repository.releaseDone(a.claim);
  }

  /** Steps 1 to 3 failed: retry with backoff, or on the fourth failure end failed with one notice. */
  async function processFailed(
    a: Attempt,
    error: unknown,
    input: FinishInput | undefined,
  ) {
    const attempts = a.row.finish?.attempts ?? 0;
    const next = nextFinishRetry(attempts, nowSeconds());
    console.warn("Meeting finish attempt failed", {
      ...logContext(a.row),
      attempts: attempts + 1,
      error,
    });
    if (a.normalInput) {
      await uploadRecording(followOnAttempt(a, a.normalInput), a.normalInput);
      keepUnsavedRecording(a);
    }
    if (next !== undefined) {
      await deps.repository.releaseForRetry(a.claim, {
        attempts: attempts + 1,
        nextAttemptAt: next,
        phase: "process",
      });
      meetingFinishRetries.inc({ phase: "process" });
      return;
    }
    await saveFailed(a, failedProcessing(input));
    console.error(MEETING_FINISH_FAILED_LOG, { ...logContext(a.row), error });
    emitMetric(LIFECYCLE_METRICS.meetingFailed, { Phase: "finish" });
    if (a.options.deliver !== false && a.row.textChannelId)
      await deliverNotice(
        a.row,
        PROCESSING_FAILED_NOTICE,
        a.signal,
        deps.transport,
      ).catch((noticeError: unknown) =>
        console.warn("Processing failed notice was not delivered", {
          ...logContext(a.row),
          error: noticeError,
        }),
      );
    await releaseDone(a);
  }

  /**
   * Steps 1 to 3. Returns the input once a terminal status is saved, or
   * undefined when the attempt already ended in a retry or a final failure.
   */
  async function processMeeting(a: Attempt): Promise<FinishInput | undefined> {
    let input: FinishInput | undefined;
    try {
      const loadedRevision = a.row.contentRevision ?? 0;
      input = withRowDecision(a.row, await loadToProcess(a));
      a.source =
        input.liveCheckpoint && !a.row.finish?.attempts
          ? "normal"
          : input.source;
      // The normal input comes from the in-memory meeting, which never takes
      // in an acknowledged edit, so every edit since this start created the
      // row is newer than it.
      a.contentBaseline = input.source === "normal" ? 0 : loadedRevision;
      // Only a recovery with no saved audio at all ends here, silently. A
      // cancellation is honoured first; a live capture with no speech is empty.
      if (!input.cancel && !input.hasSavedAudio) {
        await saveFailed(a);
        return input;
      }
      if (
        !input.cancel &&
        input.recordingJob &&
        !a.row.audioS3Key &&
        !a.row.recordingJob
      )
        await save(a, { recordingJob: input.recordingJob });
      const [artifacts, generation] = await Promise.allSettled([
        uploadInputs(a, input),
        generate(a, input),
      ]);
      if (artifacts.status === "rejected") throw artifacts.reason;
      if (generation.status === "rejected") throw generation.reason;
      const summaryDropped = generation.value;
      await saveTerminal(a, input);
      // Reported once the drop is saved, so a failed save that retries does not count it twice.
      if (summaryDropped) {
        console.warn(SUMMARY_DROPPED_LOG, logContext(a.row));
        emitMetric(LIFECYCLE_METRICS.meetingSummaryDropped);
      }
      return input;
    } catch (error) {
      if (a.signal.aborted) throw error;
      await processFailed(a, error, input);
      return undefined;
    }
  }

  async function deleteNotices(
    a: Attempt,
    channelId: string,
    ids: string[] | undefined,
  ) {
    for (const messageId of ids ?? [])
      await deps.transport
        .deleteNotesMessage({ channelId, messageId, signal: a.signal })
        .catch((error: unknown) =>
          console.warn("Failed to delete auto-record notice message", {
            ...logContext(a.row),
            error,
          }),
        );
  }

  /** The cancelled embed replaces the start message, then the same done marker a full delivery writes. */
  async function deliverCancelled(
    a: Attempt,
    input: FinishInput | undefined,
  ): Promise<DeliveryOutcome> {
    const row = a.row;
    const channelId = row.textChannelId;
    if (!channelId) return { kind: "not_applicable" };
    const payload = cancelledMessage(row, input);
    try {
      if (
        !row.startMessageId ||
        !(await deps.transport.updateMessage({
          channelId,
          messageId: row.startMessageId,
          payload,
          signal: a.signal,
        }))
      )
        await deps.transport.createMessage({
          channelId,
          payload,
          signal: a.signal,
        });
    } catch (error) {
      if (a.signal.aborted) throw error;
      return { kind: classifyDeliveryError(error), error };
    }
    await deleteNotices(a, channelId, input?.noticeMessageIds);
    await save(a, {
      delivery: { ...row.delivery, summary: ACKNOWLEDGED_SUMMARY },
      recovery: DELIVERY_DONE,
    });
    return { kind: "delivered" };
  }

  async function claimUpgrade(a: Attempt) {
    try {
      return await deps.claimUpgrade(a.row);
    } catch (error) {
      console.warn("Summary upgrade lookup failed", {
        ...logContext(a.row),
        error,
      });
      return undefined;
    }
  }

  function captureUpgradeDelivered(row: MeetingHistory, notesChunks: number) {
    const surfaces = notesChunks
      ? ["discord_summary", "discord_notes"]
      : ["discord_summary"];
    for (const surface of surfaces)
      captureEvent("upgrade_offer_delivered", {
        userId: resolveHistoryActorId(row),
        guildId: row.guildId,
        properties: { surface, event_version: 1 },
      });
  }

  /**
   * Step 4. Undefined when there is nothing to deliver. A meeting with no
   * usable speech goes through the same summary card as notes, carrying the
   * no-speech notice, so it shares the marker, readback and retry rules.
   */
  async function deliver(
    a: Attempt,
    input: FinishInput | undefined,
  ): Promise<DeliveryOutcome | undefined> {
    const row = a.row;
    if (
      row.status === MEETING_STATUS.FAILED ||
      deliverySettled(row) ||
      a.options.deliver === false
    )
      return undefined;
    if (row.status === MEETING_STATUS.CANCELLED)
      return deliverCancelled(a, input);
    // The receipt spends the week's reminder, so an aborted attempt must not claim it.
    a.signal.throwIfAborted();
    // Retried notes land on a card edited into an old message, so they do not spend the offer.
    const retried = deliversRetriedNotes(row);
    // Only a delivery that renders every message itself may acknowledge them.
    if (
      retried &&
      row.delivery === undefined &&
      !row.notesChannelId &&
      !row.notesMessageIds?.length
    )
      a.retriedFrom = row;
    const upgrade = retried ? undefined : await claimUpgrade(a);
    const outcome = await deliverMeeting({
      history: row,
      save: (patch) => saveDelivery(a, patch),
      transport: deps.transport,
      signal: a.signal,
      path: notesDeliveryPath(a.source, retried),
      extras: { upgrade },
      onAdopted: () => {
        a.retriedFrom = undefined;
      },
    });
    a.signal.throwIfAborted();
    if (outcome.kind === "delivered" && upgrade)
      captureUpgradeDelivered(row, renderedNotesCount(row) ?? 0);
    return outcome;
  }

  /** Any unexpected throw while delivering counts as a temporary failure, so it backs off and gives up. */
  async function deliverCounted(a: Attempt, input: FinishInput | undefined) {
    try {
      return await deliver(a, input);
    } catch (error) {
      if (a.signal.aborted) throw error;
      return { kind: "temporary" as const, error };
    }
  }

  async function recordDeliveryFailed(a: Attempt, error: unknown) {
    const row = a.row;
    const sent = row.notesMessageIds?.length ?? 0;
    const saved = await saveDelivery(a, {
      delivery: {
        ...row.delivery,
        notes: {
          outcome: "failed",
          intended:
            row.status === MEETING_STATUS.CANCELLED
              ? 0
              : (renderedNotesCount(row) ?? sent),
          sent,
          errors: [failedDeliveryError(error)],
        },
      },
    });
    if (!saved) lost(a);
  }

  /** Returns the retry schedule when delivery is to be retried later. */
  async function settleDelivery(
    a: Attempt,
    outcome: DeliveryOutcome | undefined,
  ): Promise<RetrySchedule | undefined> {
    if (!outcome) return undefined;
    if (outcome.kind === "delivered" || outcome.kind === "not_applicable") {
      meetingDeliveries.inc({ outcome: outcome.kind });
      return undefined;
    }
    if (outcome.kind === "temporary") {
      const finish =
        a.row.finish?.phase === "deliver" ? a.row.finish : undefined;
      const attempts = finish?.attempts ?? 0;
      const deliverSince = finish?.deliverSince ?? nowSeconds();
      const next = nextDeliveryRetry({ attempts, deliverSince }, nowSeconds());
      if (next !== undefined) {
        meetingDeliveries.inc({ outcome: "temporary" });
        console.warn("Meeting delivery will be retried", {
          ...logContext(a.row),
          error: outcome.error,
        });
        return {
          attempts: attempts + 1,
          nextAttemptAt: next,
          phase: "deliver",
          deliverSince,
        };
      }
    }
    await recordDeliveryFailed(a, outcome.error);
    meetingDeliveries.inc({ outcome: "failed" });
    if (outcome.kind === "temporary") {
      console.error(MEETING_DELIVERY_FAILED_LOG, {
        ...logContext(a.row),
        error: outcome.error,
      });
      emitMetric(LIFECYCLE_METRICS.meetingFailed, { Phase: "delivery" });
    }
    return undefined;
  }

  function followOnAttempt(
    a: Attempt,
    input: FinishInput | undefined,
  ): FollowOnAttempt {
    return {
      row: () => a.row,
      signal: a.signal,
      settledAtClaim: a.settledAtClaim,
      deliver: a.options.deliver !== false,
      input,
      loadForRecording: () => load(a),
      save: (patch) => save(a, patch),
      upload: deps.upload,
      followOns: deps.followOns,
    };
  }

  async function run(a: Attempt) {
    let input: FinishInput | undefined;
    if (!isTerminal(a.row.status)) {
      input = await processMeeting(a);
      if (!input) return;
    }
    const retry = await settleDelivery(a, await deliverCounted(a, input));
    if (retry) {
      // The local recording may not survive to the next attempt.
      await uploadRecording(followOnAttempt(a, input), input);
      keepUnsavedRecording(a);
      await deps.repository.releaseForRetry(a.claim, retry);
      meetingFinishRetries.inc({ phase: "deliver" });
      return;
    }
    await runFollowOns(followOnAttempt(a, input));
    if (a.options.deliver === false) await releaseUndeliveredHold(a);
    await releaseDone(a);
  }

  /**
   * With delivery not run, a correction held for it would wait forever, so it
   * is kept as unpublished. The row is refreshed first so a correction made
   * during this attempt is seen; a correction racing the release stays held.
   * A correction landing after the refresh saw no hold, and before
   * `releaseDone`, is stamped held, stays held and is not logged.
   *
   * A recovery value the old runtime left reads as a publication still under
   * way, so the same write removes it: the meeting is then settled and
   * unpublished. The delivery-done marker is never written, since nothing was
   * published for a later correction to edit.
   */
  async function releaseUndeliveredHold(a: Attempt) {
    if (
      !isTerminal(a.row.status) ||
      (deliverySettled(a.row) && !leftoverRecovery(a.row))
    )
      return;
    const fresh = await save(a, {});
    const leftover = leftoverRecovery(fresh);
    // A given-up delivery already released its hold in the save that recorded it.
    const released = deliverySettled(fresh)
      ? undefined
      : unpublishedLifecycleDelivery(
          {
            ...publicationSnapshot({ ...fresh, recovery: undefined }),
            lifecycleVersion: fresh.lifecycleVersion,
          },
          {},
        );
    if (!released && !leftover) return;
    const saved = await deps.repository.save(
      a.claim,
      released ? releasedHoldFields(released) : {},
      nowSeconds(),
      undefined,
      { updateDelivery: fresh.updateDelivery },
      leftover ? ["recovery"] : [],
    );
    if (saved) a.row = saved;
    else
      console.warn(
        "Undelivered meeting correction stays held",
        logContext(a.row),
      );
  }

  /**
   * Settles with the attempt, or throws its abort reason once it has stayed
   * unsettled for the grace after the abort: a step that never observes the
   * signal must not hold this worker's finish slot. Every write the abandoned
   * work could still make is conditioned on the claim and checks the signal.
   */
  async function untilAbandoned(running: Promise<void>, a: Attempt) {
    let cancelGrace: () => void = () => undefined;
    const graceEnded = new Promise<"abandoned">((resolve) => {
      const startGrace = () => {
        cancelGrace = deps.schedule(
          async () => resolve("abandoned"),
          LIFECYCLE.finishAbortGraceMs,
        );
      };
      if (a.signal.aborted) startGrace();
      else a.signal.addEventListener("abort", startGrace, { once: true });
    });
    // The abandoned work may still reject; nothing is left to report it to.
    running.catch(() => undefined);
    try {
      if ((await Promise.race([running, graceEnded])) !== "abandoned") return;
    } finally {
      cancelGrace();
    }
    console.warn(
      "Meeting finish attempt abandoned while still running",
      logContext(a.claim.history),
    );
    a.signal.throwIfAborted();
  }

  /**
   * Finishes one claimed meeting: saves its result once, delivers it, then runs
   * the follow-ons. Each step is skipped when the row already records its
   * output, so a retry after a crash resumes where the last attempt stopped.
   * An attempt that starts on a terminal row calls `load` only to recover the
   * recording, so any attempt other than the closing worker's first must be
   * given the recovery loader.
   */
  async function finishMeeting(
    claim: FinishClaim,
    loadInput: Load,
    options: FinishOptions = {},
  ): Promise<void> {
    const controller = new AbortController();
    const a: Attempt = {
      claim,
      row: claim.history,
      controller,
      signal: controller.signal,
      options,
      settledAtClaim: deliverySettled(claim.history),
      source: "recovery",
      load: loadInput,
      localDirectories: [],
      keepLocal: false,
      contentBaseline: 0,
    };
    const stop = () => controller.abort(options.signal?.reason);
    if (options.signal?.aborted) stop();
    else options.signal?.addEventListener("abort", stop, { once: true });
    const startedMs = deps.nowMs();
    let ended = false;
    let cancelRenewal: () => void;
    const renew = async () => {
      if (deps.nowMs() - startedMs >= LIFECYCLE.finishAttemptMaxMs) {
        controller.abort(new Error("Meeting finish attempt exceeded its cap"));
        return;
      }
      try {
        if (!(await deps.repository.renew(claim, nowSeconds()))) {
          controller.abort(new FinishClaimLost());
          return;
        }
      } catch (error) {
        console.warn("Meeting finish claim renewal failed", {
          ...logContext(claim.history),
          error,
        });
      }
      // A renewal still in flight when the attempt ends must not keep the claim alive.
      if (!ended && !controller.signal.aborted)
        cancelRenewal = deps.schedule(renew, LIFECYCLE.finishClaimRenewMs);
    };
    cancelRenewal = deps.schedule(renew, LIFECYCLE.finishClaimRenewMs);
    try {
      await untilAbandoned(run(a), a);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
      console.warn("Meeting finish attempt stopped", {
        ...logContext(claim.history),
        reason: controller.signal.reason,
      });
    } finally {
      ended = true;
      options.signal?.removeEventListener("abort", stop);
      cancelRenewal();
      if (controller.signal.aborted) keepUnsavedRecording(a);
      const kept = a.keepLocal ? a.normalInput?.localDirectory : undefined;
      if (!kept) await a.normalInput?.recordingReady;
      for (const directory of a.localDirectories.filter((d) => d !== kept))
        await fs
          .rm(directory, { recursive: true, force: true })
          .catch((error: unknown) =>
            console.warn("Meeting local directory was not removed", {
              ...logContext(claim.history),
              error,
            }),
          );
    }
  }

  return { finishMeeting };
}

export type MeetingFinisher = ReturnType<typeof createMeetingFinisher>;

function claimHistoryUpgrade(history: MeetingHistory) {
  const startTime = new Date(history.timestamp);
  return claimSummaryUpgrade({
    guildId: history.guildId,
    meetingId: history.meetingId,
    transcribeMeeting: history.transcribeMeeting,
    generateNotes: history.generateNotes,
    notesText: history.notes,
    processing: history.processing,
    startTime,
    endTime: new Date(startTime.getTime() + history.duration * MS_PER_SECOND),
  });
}

function defaultDeps(): MeetingFinishDeps {
  const transport = createDiscordMessageTransport({
    token: config.discord.botToken,
  });
  return {
    repository: getMeetingFinishRepository(),
    transport,
    upload: uploadVerifiedObjectToS3,
    notes: ensureMeetingNotes,
    summaries: ensureMeetingSummaries,
    claimUpgrade: claimHistoryUpgrade,
    followOns: defaultFinishFollowOns(transport),
    nowMs: Date.now,
    pause: async (delayMs, signal) => {
      await pause(delayMs, undefined, { signal });
    },
    schedule(run, delayMs) {
      const timer = setTimeout(() => void run(), delayMs);
      timer.unref();
      return () => clearTimeout(timer);
    },
  };
}

let processFinisher: MeetingFinisher | undefined;
export function finishMeeting(
  claim: FinishClaim,
  load: Load,
  options?: FinishOptions,
): Promise<void> {
  processFinisher ??= createMeetingFinisher(defaultDeps());
  return processFinisher.finishMeeting(claim, load, options);
}
