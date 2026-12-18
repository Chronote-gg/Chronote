import { PERSONAL_MEDIA_UPLOAD_S3_PREFIX } from "../constants";
import { getFeedbackRepository } from "../repositories/feedbackRepository";
import { getMeetingHistoryRepository } from "../repositories/meetingHistoryRepository";
import { getMeetingShareRepository } from "../repositories/meetingShareRepository";
import { getMeetingUserIndexRepository } from "../repositories/meetingUserIndexRepository";
import { getNotionIntegrationRepository } from "../repositories/notionIntegrationRepository";
import { getPersonalMediaUploadRepository } from "../repositories/personalMediaUploadRepository";
import type { MeetingHistory } from "../types/db";
import { meetingDeletionRefusal } from "../utils/meetingDeletion";
import {
  buildPersonalMeetingGuildId,
  isPersonalMeeting,
  resolveMeetingOwnerUserId,
} from "../utils/meetingOwnership";
import {
  buildGuildShareIndexRecords,
  buildMeetingUserIndexRecords,
} from "../utils/meetingUserIndex";
import { deleteDiscordMessage } from "./discordMessageService";
import { buildFeedbackPk } from "./feedbackHelpers";
import { deleteAllObjectVersionsUnderPrefix } from "./storageService";
import { getRecordingArtifactFolder } from "./uploadService";

export class MeetingDeletionRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MeetingDeletionRefused";
  }
}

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
  now: string,
): MeetingHistory {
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
    deletedAt: now,
    deletedByUserId,
    updatedAt: now,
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
export function meetingArtifactPrefixes(row: MeetingHistory): string[] {
  const storedFolders = [row.audioS3Key, row.transcriptS3Key, row.chatS3Key]
    .map(folderOf)
    .filter((folder) => folder !== undefined);
  if (isPersonalMeeting(row)) {
    const owner = resolveMeetingOwnerUserId(row);
    const uploadId = row.meetingId;
    if (
      !hasSingleSegment(owner) ||
      !hasSingleSegment(uploadId) ||
      row.guildId !== buildPersonalMeetingGuildId(owner)
    )
      throw new Error("Personal meeting storage identity is invalid");
    const processed = `personal/${owner}/${uploadId}/`;
    if (storedFolders.some((folder) => !folder.startsWith(processed)))
      throw new Error("Personal meeting artifact is outside its folder");
    return [
      processed,
      `${PERSONAL_MEDIA_UPLOAD_S3_PREFIX}${owner}/${uploadId}/`,
    ];
  }
  if (
    !hasSingleSegment(row.guildId) ||
    !hasSingleSegment(row.channelId) ||
    !hasSingleSegment(row.meetingId)
  )
    throw new Error("Meeting storage identity is invalid");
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
    throw new Error("Meeting artifact is outside its folder");
  return folders;
}

type MessageTarget = { channelId: string; messageId: string };

/** Every Discord message the row records having posted for this meeting. */
export function meetingDiscordMessages(row: MeetingHistory): MessageTarget[] {
  const textChannelId = row.textChannelId;
  const notesChannelId = row.notesChannelId ?? textChannelId;
  const targets: Partial<MessageTarget>[] = [
    { channelId: textChannelId, messageId: row.startMessageId },
    { channelId: textChannelId, messageId: row.summaryMessageId },
    ...(row.notesMessageIds ?? []).map((messageId) => ({
      channelId: notesChannelId,
      messageId,
    })),
    ...(row.updateDelivery?.createdCandidates ?? []),
    ...(row.updateDelivery?.cleanupCandidates ?? []),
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
  deleteS3Prefix: (prefix: string) => Promise<unknown>;
  personalUploads: Pick<
    ReturnType<typeof getPersonalMediaUploadRepository>,
    "deleteWithSegments"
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
  ) => Promise<boolean>;
  now: () => string;
};

const defaultDeps = (): MeetingDeletionDeps => ({
  rows: getMeetingHistoryRepository(),
  deleteS3Prefix: (prefix) => deleteAllObjectVersionsUnderPrefix(prefix),
  personalUploads: getPersonalMediaUploadRepository(),
  userIndex: getMeetingUserIndexRepository(),
  shares: getMeetingShareRepository(),
  feedback: getFeedbackRepository(),
  notion: getNotionIntegrationRepository(),
  deleteDiscordMessage,
  now: () => new Date().toISOString(),
});

async function deleteDiscordPosts(
  deps: MeetingDeletionDeps,
  row: MeetingHistory,
) {
  for (const target of meetingDiscordMessages(row)) {
    try {
      await deps.deleteDiscordMessage(target.channelId, target.messageId);
    } catch (error) {
      console.warn("Meeting delete could not remove a Discord message", {
        guildId: row.guildId,
        meetingId: row.meetingId,
        error,
      });
    }
  }
}

async function deleteSatelliteRows(
  deps: MeetingDeletionDeps,
  row: MeetingHistory,
  userId: string,
) {
  await deps.userIndex.delete([
    ...buildMeetingUserIndexRecords(row),
    ...buildGuildShareIndexRecords(row),
  ]);
  const share = await deps.shares.getByMeetingId(
    row.guildId,
    row.channelId_timestamp,
  );
  if (share) await deps.shares.delete(share);
  await deps.feedback.deleteTarget(
    buildFeedbackPk("meeting_summary", row.channelId_timestamp),
    row.guildId,
  );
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
 * Permanently deletes one meeting's content. Each step is idempotent and the
 * row stays visible until the final stub write, so a failure part-way is
 * recovered by running the delete again.
 */
export async function deleteMeetingPermanently(
  input: { guildId: string; channelIdTimestamp: string; userId: string },
  deps: MeetingDeletionDeps = defaultDeps(),
): Promise<void> {
  const row = await deps.rows.getIncludingDeleted(
    input.guildId,
    input.channelIdTimestamp,
  );
  if (!row) throw new MeetingNotFoundForDeletion();
  if (row.deletedAt) return;
  const refusal = meetingDeletionRefusal(row);
  if (refusal) throw new MeetingDeletionRefused(refusal);

  for (const prefix of meetingArtifactPrefixes(row))
    await deps.deleteS3Prefix(prefix);
  if (isPersonalMeeting(row))
    await deps.personalUploads.deleteWithSegments(row.meetingId);
  await deleteSatelliteRows(deps, row, input.userId);
  await deleteDiscordPosts(deps, row);

  const stub = buildDeletedMeetingStub(row, input.userId, deps.now());
  if (await deps.rows.replaceWithDeletedStub(stub)) return;
  const current = await deps.rows.getIncludingDeleted(
    input.guildId,
    input.channelIdTimestamp,
  );
  if (!current) throw new MeetingNotFoundForDeletion();
  if (current.deletedAt) return;
  throw new MeetingDeletionRefused(
    meetingDeletionRefusal(current) ??
      "This meeting changed while it was being deleted. Try again.",
  );
}
