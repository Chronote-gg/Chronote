import { TRPCError } from "@trpc/server";
import { randomBytes } from "crypto";
import {
  getMeetingShareRepository,
  type MeetingShareRepository,
} from "../repositories/meetingShareRepository";
import type {
  MeetingShareByMeetingRecord,
  MeetingShareRecord,
  MeetingShareVisibility,
} from "../types/db";
import { nowIso } from "../utils/time";

export type MeetingShareVisibilityInput = "private" | MeetingShareVisibility;

export type MeetingShareState = {
  visibility: MeetingShareVisibilityInput;
  shareId?: string;
  sharedAt?: string;
  sharedByUserId?: string;
  sharedByTag?: string;
  rotated: boolean;
};

const buildPartitionKey = (guildId: string) => `GUILD#${guildId}`;
const buildShareSortKey = (shareId: string) => `SHARE#${shareId}`;
const buildMeetingSortKey = (meetingId: string) => `MEETING#${meetingId}`;

const generateShareId = () => randomBytes(32).toString("base64url");

const buildShareRecord = (options: {
  guildId: string;
  meetingId: string;
  shareId: string;
  visibility: MeetingShareVisibility;
  sharedAt: string;
  sharedByUserId: string;
  sharedByTag?: string;
  rotatedAt?: string;
  accessVersion?: number;
}): MeetingShareRecord => ({
  pk: buildPartitionKey(options.guildId),
  sk: buildShareSortKey(options.shareId),
  type: "meetingShare",
  guildId: options.guildId,
  meetingId: options.meetingId,
  shareId: options.shareId,
  visibility: options.visibility,
  sharedAt: options.sharedAt,
  sharedByUserId: options.sharedByUserId,
  sharedByTag: options.sharedByTag,
  rotatedAt: options.rotatedAt,
  accessVersion: options.accessVersion,
});

const buildByMeetingRecord = (options: {
  guildId: string;
  meetingId: string;
  shareId: string;
  visibility: MeetingShareVisibility;
  updatedAt: string;
  accessVersion?: number;
}): MeetingShareByMeetingRecord => ({
  pk: buildPartitionKey(options.guildId),
  sk: buildMeetingSortKey(options.meetingId),
  type: "meetingShareByMeeting",
  guildId: options.guildId,
  meetingId: options.meetingId,
  shareId: options.shareId,
  visibility: options.visibility,
  updatedAt: options.updatedAt,
  accessVersion: options.accessVersion,
});

const resolveMissingShareState = (
  visibility: MeetingShareVisibilityInput = "private",
): MeetingShareState => ({
  visibility,
  rotated: false,
});

export async function getMeetingShareStateForMeetingService(params: {
  guildId: string;
  meetingId: string;
  accessVersion?: number;
}): Promise<MeetingShareState> {
  const repo = getMeetingShareRepository();
  const byMeeting = await repo.getByMeetingId(params.guildId, params.meetingId);
  if (!byMeeting || byMeeting.accessVersion !== params.accessVersion) {
    return resolveMissingShareState("private");
  }
  const share = await repo.getByShareId(params.guildId, byMeeting.shareId);
  if (!share || share.accessVersion !== params.accessVersion) {
    return resolveMissingShareState("private");
  }
  return {
    visibility: share.visibility,
    shareId: share.shareId,
    sharedAt: share.sharedAt,
    sharedByUserId: share.sharedByUserId,
    sharedByTag: share.sharedByTag,
    rotated: false,
  };
}

const shareConflict = () =>
  new TRPCError({
    code: "CONFLICT",
    message: "Meeting sharing changed. Refresh and try again.",
  });

async function disableMeetingShare(
  repo: MeetingShareRepository,
  existing: MeetingShareByMeetingRecord | undefined,
): Promise<MeetingShareState> {
  if (existing && !(await repo.delete(existing))) throw shareConflict();
  return resolveMissingShareState("private");
}

function checkExpectedShare(
  existing: MeetingShareByMeetingRecord | undefined,
  {
    accessVersion,
    expectedShareId,
  }: { accessVersion?: number; expectedShareId?: string | null },
) {
  if (existing && (existing.accessVersion ?? 0) > (accessVersion ?? 0))
    throw shareConflict();
  if (expectedShareId === undefined) return;
  const currentId =
    existing && existing.accessVersion === accessVersion
      ? existing.shareId
      : null;
  if (expectedShareId !== currentId) throw shareConflict();
}

export async function setMeetingShareVisibilityService(params: {
  guildId: string;
  meetingId: string;
  visibility: MeetingShareVisibilityInput;
  sharedByUserId: string;
  sharedByTag?: string;
  forceRotate?: boolean;
  expectedShareId?: string | null;
  accessVersion?: number;
}): Promise<MeetingShareState> {
  const repo = getMeetingShareRepository();
  const existing = await repo.getByMeetingId(params.guildId, params.meetingId);

  checkExpectedShare(existing, params);

  if (params.visibility === "private")
    return disableMeetingShare(repo, existing);

  const requestedVisibility = params.visibility;
  const now = nowIso();

  const shouldReuse =
    existing != null &&
    existing.accessVersion === params.accessVersion &&
    existing.visibility === requestedVisibility &&
    params.forceRotate !== true;
  const shareId = shouldReuse ? existing.shareId : generateShareId();
  const rotated = Boolean(existing && !shouldReuse);

  const shareRecord = buildShareRecord({
    guildId: params.guildId,
    meetingId: params.meetingId,
    shareId,
    visibility: requestedVisibility,
    sharedAt: now,
    sharedByUserId: params.sharedByUserId,
    sharedByTag: params.sharedByTag,
    rotatedAt: rotated ? now : undefined,
    accessVersion: params.accessVersion,
  });
  const byMeetingRecord = buildByMeetingRecord({
    guildId: params.guildId,
    meetingId: params.meetingId,
    shareId,
    visibility: requestedVisibility,
    updatedAt: now,
    accessVersion: params.accessVersion,
  });
  const updated = await repo.write({
    share: shareRecord,
    byMeeting: byMeetingRecord,
    expectedShareId: existing?.shareId,
  });
  if (!updated) throw shareConflict();

  return {
    visibility: requestedVisibility,
    shareId,
    sharedAt: now,
    sharedByUserId: params.sharedByUserId,
    sharedByTag: params.sharedByTag,
    rotated,
  };
}

export async function getMeetingShareRecordByShareIdService(params: {
  guildId: string;
  shareId: string;
}): Promise<MeetingShareRecord | undefined> {
  const repo = getMeetingShareRepository();
  const share = await repo.getByShareId(params.guildId, params.shareId);
  if (!share) return undefined;
  const current = await repo.getByMeetingId(params.guildId, share.meetingId);
  if (
    current?.shareId !== share.shareId ||
    current.accessVersion !== share.accessVersion
  )
    return undefined;
  return share;
}
