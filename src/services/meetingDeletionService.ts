import {
  PERSONAL_MEDIA_UPLOAD_S3_PREFIX,
  PERSONAL_MEDIA_UPLOAD_URL_EXPIRY_SECONDS,
} from "../constants";
import { getFeedbackRepository } from "../repositories/feedbackRepository";
import { getMeetingHistoryRepository } from "../repositories/meetingHistoryRepository";
import { getMeetingShareRepository } from "../repositories/meetingShareRepository";
import { getMeetingUserIndexRepository } from "../repositories/meetingUserIndexRepository";
import { getNotionIntegrationRepository } from "../repositories/notionIntegrationRepository";
import { getPersonalMediaUploadRepository } from "../repositories/personalMediaUploadRepository";
import type { MeetingHistory } from "../types/db";
import { knownCleanupCandidates } from "../types/meetingUpdateCleanup";
import { knownCreatedCandidates } from "../types/meetingUpdateDelivery";
import {
  deletedStubPins,
  meetingDeletionRefusal,
} from "../utils/meetingDeletion";
import {
  buildPersonalMeetingGuildId,
  isPersonalMeeting,
  resolveMeetingOwnerUserId,
} from "../utils/meetingOwnership";
import {
  buildGuildShareIndexRecords,
  buildMeetingUserIndexRecords,
} from "../utils/meetingUserIndex";
import { setTimeout as sleep } from "node:timers/promises";
import { deleteDiscordMessage } from "./discordMessageService";
import { DiscordMessageHttpError } from "./discordMessageEditor";
import { buildFeedbackPk } from "./feedbackHelpers";
import { deleteAllObjectVersionsUnderPrefix } from "./storageService";
import { getRecordingArtifactFolder } from "./uploadService";

export class MeetingDeletionRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MeetingDeletionRefused";
  }
}

/** A stored key or id that does not fit the meeting's own folder. Fails closed. */
export class MeetingArtifactsUnmatched extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MeetingArtifactsUnmatched";
  }
}

/** Discord rejected our bot token (401); the posts still exist. */
export class MeetingDiscordUnreachable extends Error {
  constructor() {
    super(
      "Chronote could not reach Discord to remove this meeting's posts. Nothing more was deleted. Contact support.",
    );
    this.name = "MeetingDiscordUnreachable";
  }
}

/** The delete ran out of time part-way; running it again continues it. */
export class MeetingDeletionTimedOut extends Error {
  constructor() {
    super("Deleting is taking longer than expected. Delete again to finish.");
    this.name = "MeetingDeletionTimedOut";
  }
}

/**
 * The whole delete must finish inside one portal request. The API ALB leaves
 * its idle timeout at the AWS default of 60 seconds (`_infra/api.tf` sets no
 * `idle_timeout`), and the tunnel CloudFront origins read for 60 seconds.
 */
export const MEETING_DELETION_DEADLINE_MS = 45_000;

export class MeetingNotFoundForDeletion extends Error {
  constructor() {
    super("Meeting not found");
    this.name = "MeetingNotFoundForDeletion";
  }
}

/**
 * The stub is an allowlist: only the fields named here survive, so a content
 * field added to MeetingHistory later is deleted by default. Kept fields are
 * identity, timing, usage inputs and numeric or enum capture diagnostics.
 */
export function buildDeletedMeetingStub(
  row: MeetingHistory,
  deletedByUserId: string,
  now: Date,
): MeetingHistory {
  const deletedAt = now.toISOString();
  return {
    guildId: row.guildId,
    channelId_timestamp: row.channelId_timestamp,
    meetingId: row.meetingId,
    channelId: row.channelId,
    timestamp: row.timestamp,
    duration: row.duration,
    status: row.status,
    transcribeMeeting: row.transcribeMeeting,
    generateNotes: row.generateNotes,
    ownershipScope: row.ownershipScope,
    isAutoRecording: row.isAutoRecording,
    startReason: row.startReason,
    endReason: row.endReason,
    processing: row.processing,
    capture: row.capture,
    captureCoverage: row.captureCoverage,
    audioLoss: row.audioLoss,
    notesDeliveryTiming: row.notesDeliveryTiming,
    participants: [],
    deletedAt,
    deletedByUserId,
    updatedAt: deletedAt,
  };
}

const hasSingleSegment = (value: string | null | undefined): value is string =>
  !!value && !value.includes("/");

const folderOf = (key: string | undefined) =>
  key?.includes("/") ? key.slice(0, key.lastIndexOf("/") + 1) : undefined;

/** A guild meeting folder is `<root>/<guildId>/<channelId>_<meetingId>_<time>/`. */
function isGuildMeetingFolder(row: MeetingHistory, folder: string) {
  if (!folder.endsWith("/")) return false;
  const parts = folder.slice(0, -1).split("/");
  const leaf = parts.at(-1) ?? "";
  const leafPrefix = `${row.channelId}_${row.meetingId}_`;
  return (
    parts.at(-2) === row.guildId &&
    leaf.startsWith(leafPrefix) &&
    leaf.length > leafPrefix.length
  );
}

/**
 * Every S3 folder that holds this meeting's objects, each ending in "/" so a
 * prefix delete cannot reach a sibling meeting whose name shares a leading
 * substring. Throws rather than guess when a stored key falls outside them.
 */
/** Every S3 key the row records, wherever it sits. Add new key fields here. */
const storedKeys = (row: MeetingHistory) =>
  [
    row.audioS3Key,
    row.transcriptS3Key,
    row.chatS3Key,
    row.checkpoint?.manifest.key,
    row.recoveryTranscript?.object.key,
    row.fixtureTranscript?.key,
  ].filter((key) => key !== undefined);

function assertKeysInside(row: MeetingHistory, folders: string[]) {
  const outside = storedKeys(row).some(
    (key) => !folders.some((folder) => key.startsWith(folder)),
  );
  if (outside)
    throw new MeetingArtifactsUnmatched(
      "Meeting artifact is outside its folder",
    );
}

export function meetingArtifactPrefixes(row: MeetingHistory): string[] {
  if (isPersonalMeeting(row)) {
    const owner = resolveMeetingOwnerUserId(row);
    const uploadId = row.meetingId;
    if (
      !hasSingleSegment(owner) ||
      !hasSingleSegment(uploadId) ||
      row.guildId !== buildPersonalMeetingGuildId(owner)
    )
      throw new MeetingArtifactsUnmatched(
        "Personal meeting storage identity is invalid",
      );
    const personalFolders = [
      `personal/${owner}/${uploadId}/`,
      `${PERSONAL_MEDIA_UPLOAD_S3_PREFIX}${owner}/${uploadId}/`,
    ];
    assertKeysInside(row, personalFolders);
    return personalFolders;
  }
  if (
    !hasSingleSegment(row.guildId) ||
    !hasSingleSegment(row.channelId) ||
    !hasSingleSegment(row.meetingId)
  )
    throw new MeetingArtifactsUnmatched("Meeting storage identity is invalid");
  const storedFolders = [row.audioS3Key, row.transcriptS3Key, row.chatS3Key]
    .map(folderOf)
    .filter((folder) => folder !== undefined);
  const folders = [
    ...new Set([
      getRecordingArtifactFolder({
        guildId: row.guildId,
        channelId: row.channelId,
        meetingId: row.meetingId,
        reservedAt: row.timestamp,
      }),
      ...(row.checkpoint ? [row.checkpoint.artifactFolder] : []),
      ...storedFolders,
    ]),
  ];
  if (folders.some((folder) => !isGuildMeetingFolder(row, folder)))
    throw new MeetingArtifactsUnmatched(
      "Meeting artifact is outside its folder",
    );
  assertKeysInside(row, folders);
  return folders;
}

type MessageTarget = { channelId: string; messageId: string };

/** Every Discord message the row records having posted for this meeting. */
export function meetingDiscordMessages(row: MeetingHistory): MessageTarget[] {
  const textChannelId = row.textChannelId;
  const notesChannelId = row.notesChannelId ?? textChannelId;
  const delivery = row.updateDelivery;
  const targets: Partial<MessageTarget>[] = [
    { channelId: textChannelId, messageId: row.startMessageId },
    { channelId: textChannelId, messageId: row.summaryMessageId },
    ...(row.notesMessageIds ?? []).map((messageId) => ({
      channelId: notesChannelId,
      messageId,
    })),
    ...(delivery?.createdCandidates ?? []),
    ...(delivery?.cleanupCandidates ?? []),
    ...(delivery ? knownCreatedCandidates(delivery.progress) : []),
    ...(delivery ? knownCleanupCandidates(delivery.progress) : []),
  ];
  const seen = new Set<string>();
  return targets.filter((target): target is MessageTarget => {
    if (!target.channelId || !target.messageId) return false;
    const key = `${target.channelId}/${target.messageId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export type MeetingDeletionDeps = {
  rows: Pick<
    ReturnType<typeof getMeetingHistoryRepository>,
    "getIncludingDeleted" | "replaceWithDeletedStub"
  >;
  deleteS3Prefix: (prefix: string, signal: AbortSignal) => Promise<unknown>;
  personalUploads: Pick<
    ReturnType<typeof getPersonalMediaUploadRepository>,
    "get" | "deleteWithSegments"
  >;
  userIndex: Pick<ReturnType<typeof getMeetingUserIndexRepository>, "delete">;
  shares: Pick<
    ReturnType<typeof getMeetingShareRepository>,
    "getByMeetingId" | "delete"
  >;
  feedback: Pick<ReturnType<typeof getFeedbackRepository>, "deleteTarget">;
  notion: Pick<
    ReturnType<typeof getNotionIntegrationRepository>,
    "deleteMeetingExport" | "deleteAutomationMeetingExport"
  >;
  deleteDiscordMessage: (
    channelId: string,
    messageId: string,
    signal: AbortSignal,
  ) => Promise<boolean>;
  now: () => Date;
  deadlineMs: number;
};

const defaultDeps = (): MeetingDeletionDeps => ({
  rows: getMeetingHistoryRepository(),
  deleteS3Prefix: (prefix, signal) =>
    deleteAllObjectVersionsUnderPrefix(prefix, undefined, signal),
  personalUploads: getPersonalMediaUploadRepository(),
  userIndex: getMeetingUserIndexRepository(),
  shares: getMeetingShareRepository(),
  feedback: getFeedbackRepository(),
  notion: getNotionIntegrationRepository(),
  deleteDiscordMessage,
  now: () => new Date(),
  deadlineMs: MEETING_DELETION_DEADLINE_MS,
});

const epochSeconds = (date: Date) => Math.floor(date.getTime() / 1000);

/**
 * A personal upload's presigned POSTs are issued only before the job is
 * queued and live for PERSONAL_MEDIA_UPLOAD_URL_EXPIRY_SECONDS. Until that
 * window has passed one could still re-create an upload object after delete.
 */
async function personalUploadRefusal(
  deps: MeetingDeletionDeps,
  row: MeetingHistory,
  now: Date,
): Promise<string | undefined> {
  if (!isPersonalMeeting(row)) return undefined;
  const job = await deps.personalUploads.get(row.meetingId);
  if (!job) return undefined;
  if (job.status !== "complete" && job.status !== "failed")
    return "This upload is still being received or processed. Try again once it has finished.";
  const lastSigning = Date.parse(job.queuedAt ?? job.createdAt);
  const safeAt = lastSigning + PERSONAL_MEDIA_UPLOAD_URL_EXPIRY_SECONDS * 1000;
  if (now.getTime() < safeAt)
    return `This upload finished moments ago. Try again in ${Math.ceil((safeAt - now.getTime()) / 60_000)} minutes.`;
  return undefined;
}

/** Attempts per Discord message before a re-run is asked for. */
const DISCORD_DELETE_ATTEMPTS = 3;
const DISCORD_RETRY_FALLBACK_MS = 1_000;

/**
 * done: gone (404) or not ours to delete (403 missing access, and other 4xx
 * such as 400 for an id Discord will never accept), so retrying cannot help.
 * retry: rate limits, server errors and network failures may succeed later.
 * stop: 401 means our bot token is bad; the post still exists, so the delete
 * stops before the stub and keeps the message ids for a re-run.
 */
function classifyDiscordFailure(error: unknown): "done" | "retry" | "stop" {
  if (!(error instanceof DiscordMessageHttpError)) return "retry";
  if (error.status === 401) return "stop";
  return error.status === 429 || error.status >= 500 ? "retry" : "done";
}

const retryDelayMs = (error: unknown) =>
  error instanceof DiscordMessageHttpError &&
  error.retryAfterSeconds !== undefined
    ? error.retryAfterSeconds * 1000
    : DISCORD_RETRY_FALLBACK_MS;

/** Logs a failed delete; true when the post is gone or not ours to delete. */
function discordPostIsDone(row: MeetingHistory, error: unknown): boolean {
  const outcome = classifyDiscordFailure(error);
  const log = outcome === "stop" ? console.error : console.warn;
  log("Meeting delete could not remove a Discord message", {
    guildId: row.guildId,
    meetingId: row.meetingId,
    outcome,
    error,
  });
  if (outcome === "stop") throw new MeetingDiscordUnreachable();
  return outcome === "done";
}

/** Deletes one message; returns false if it may still exist and a re-run should retry it. */
async function deleteDiscordPost(
  deps: MeetingDeletionDeps,
  row: MeetingHistory,
  target: MessageTarget,
  signal: AbortSignal,
): Promise<boolean> {
  for (let attempt = 1; attempt <= DISCORD_DELETE_ATTEMPTS; attempt += 1) {
    try {
      await deps.deleteDiscordMessage(
        target.channelId,
        target.messageId,
        signal,
      );
      return true;
    } catch (error) {
      if (signal.aborted) throw error;
      if (discordPostIsDone(row, error)) return true;
      if (attempt < DISCORD_DELETE_ATTEMPTS)
        await sleep(retryDelayMs(error), undefined, { signal });
    }
  }
  return false;
}

/**
 * Best effort for posts Chronote can no longer delete, but a post that may
 * still exist keeps the row's message ids: the delete stops before the stub
 * so running it again retries them.
 */
async function deleteDiscordPosts(
  deps: MeetingDeletionDeps,
  row: MeetingHistory,
  signal: AbortSignal,
) {
  let remaining = 0;
  for (const target of meetingDiscordMessages(row)) {
    signal.throwIfAborted();
    if (!(await deleteDiscordPost(deps, row, target, signal))) remaining += 1;
  }
  if (remaining > 0) throw new MeetingDeletionTimedOut();
}

async function deleteSatelliteRows(
  deps: MeetingDeletionDeps,
  row: MeetingHistory,
  userId: string,
  signal: AbortSignal,
) {
  const share = await deps.shares.getByMeetingId(
    row.guildId,
    row.channelId_timestamp,
  );
  if (share) await deps.shares.delete(share);
  await deps.feedback.deleteTarget(
    buildFeedbackPk("meeting_summary", row.channelId_timestamp),
    row.guildId,
    signal,
  );
  signal.throwIfAborted();
  // Notion pages already exported stay in Notion; only our pointers go.
  await deps.notion.deleteAutomationMeetingExport({
    guildId: row.guildId,
    meetingId: row.channelId_timestamp,
  });
  await deps.notion.deleteMeetingExport({
    userId,
    guildId: row.guildId,
    meetingId: row.channelId_timestamp,
  });
}

/**
 * Runs after the stub write. A pointer to a stub already reads as missing,
 * so a failure here leaves a harmless orphan pointer rather than failing a
 * delete that has finished. The stub lacks the participants and grants the
 * records derive from, so a re-run cannot rebuild them; the row read before
 * the stub is used.
 */
async function deleteUserIndexPointers(
  deps: MeetingDeletionDeps,
  row: MeetingHistory,
) {
  try {
    await deps.userIndex.delete([
      ...buildMeetingUserIndexRecords(row),
      ...buildGuildShareIndexRecords(row),
    ]);
  } catch (error) {
    console.error("Meeting delete left user index pointers behind", {
      guildId: row.guildId,
      meetingId: row.meetingId,
      error,
    });
  }
}

async function refusalFor(
  deps: MeetingDeletionDeps,
  row: MeetingHistory,
  now: Date,
) {
  return (
    meetingDeletionRefusal(row, epochSeconds(now)) ??
    (await personalUploadRefusal(deps, row, now))
  );
}

/**
 * Why a delete would be refused right now, for display. Server meetings need
 * no read; personal meetings read their upload job once.
 */
export async function currentMeetingDeletionRefusal(
  row: MeetingHistory,
): Promise<string | null> {
  const deps = defaultDeps();
  return (await refusalFor(deps, row, deps.now())) ?? null;
}

function artifactPrefixesOrThrow(row: MeetingHistory) {
  try {
    return meetingArtifactPrefixes(row);
  } catch (error) {
    if (error instanceof MeetingArtifactsUnmatched)
      console.error("Meeting delete could not match stored files", {
        guildId: row.guildId,
        meetingId: row.meetingId,
        reason: error.message,
      });
    throw error;
  }
}

async function runDeletion(
  input: { guildId: string; channelIdTimestamp: string; userId: string },
  deps: MeetingDeletionDeps,
  signal: AbortSignal,
) {
  const row = await deps.rows.getIncludingDeleted(
    input.guildId,
    input.channelIdTimestamp,
  );
  if (!row) throw new MeetingNotFoundForDeletion();
  if (row.deletedAt) return;
  const refusal = await refusalFor(deps, row, deps.now());
  if (refusal) throw new MeetingDeletionRefused(refusal);

  for (const prefix of artifactPrefixesOrThrow(row)) {
    try {
      await deps.deleteS3Prefix(prefix, signal);
    } catch (error) {
      if (!signal.aborted)
        console.error("Meeting delete could not remove stored files", {
          guildId: row.guildId,
          meetingId: row.meetingId,
          prefix,
          error,
        });
      throw error;
    }
  }
  if (isPersonalMeeting(row))
    await deps.personalUploads.deleteWithSegments(row.meetingId);
  // Discord before the rows that let people find the meeting, so a post that
  // may still exist leaves the meeting listed for the re-run.
  await deleteDiscordPosts(deps, row, signal);
  await deleteSatelliteRows(deps, row, input.userId, signal);
  signal.throwIfAborted();

  const stub = buildDeletedMeetingStub(row, input.userId, deps.now());
  if (await deps.rows.replaceWithDeletedStub(stub, deletedStubPins(row))) {
    await deleteUserIndexPointers(deps, row);
    return;
  }
  const current = await deps.rows.getIncludingDeleted(
    input.guildId,
    input.channelIdTimestamp,
  );
  if (!current) throw new MeetingNotFoundForDeletion();
  if (current.deletedAt) return;
  throw new MeetingDeletionRefused(
    meetingDeletionRefusal(current, epochSeconds(deps.now())) ??
      "This meeting changed while it was being deleted. Try again.",
  );
}

/**
 * Permanently deletes one meeting's content. Order: S3 folders, personal
 * upload rows, Discord posts, share, feedback and Notion pointers, the stub
 * write, then the user index (what lists personal meetings) once the stub
 * already hides the meeting.
 * Each step is idempotent and the row stays visible until the stub write,
 * so a failure or the deadline part-way is recovered by deleting again.
 */
export async function deleteMeetingPermanently(
  input: { guildId: string; channelIdTimestamp: string; userId: string },
  deps: MeetingDeletionDeps = defaultDeps(),
): Promise<void> {
  const signal = AbortSignal.timeout(deps.deadlineMs);
  try {
    await runDeletion(input, deps, signal);
  } catch (error) {
    if (signal.aborted) throw new MeetingDeletionTimedOut();
    throw error;
  }
}
