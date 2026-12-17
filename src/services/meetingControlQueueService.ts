import { canReadLiveMeetingChannels } from "./liveMeetingAccess";
import { resolveServerMeetingArtifactAccess } from "./meetingArtifactAccessService";
import crypto from "node:crypto";
import { getActiveMeetingLeaseForGuild, isLeaseActive } from "./meetingLease";
import { getMeetingControlCommandRepository } from "../repositories/meetingControlCommandRepository";
import { MEETING_STATUS } from "../types/meetingLifecycle";
import { MEETING_CONTROL_COMMAND_TYPES } from "../types/meetingControl";
import type {
  MeetingControlCommand,
  MeetingControlCommandInput,
  MeetingControlCommandResult,
  MeetingControlCommandType,
} from "../types/meetingControl";

const COMMAND_TTL_SECONDS = 15 * 60;
const DEFAULT_WAIT_TIMEOUT_MS = 25_000;
const WAIT_POLL_INTERVAL_MS = 500;

export type QueueMeetingControlCommandInput = {
  commandType: MeetingControlCommandType;
  userId: string;
  input: MeetingControlCommandInput;
  targetOwnerInstanceId?: string;
  waitTimeoutMs?: number;
};

export type MeetingControlCommandSnapshot = {
  requestId: string;
  queueStatus: MeetingControlCommand["queueStatus"];
  commandType: MeetingControlCommandType;
  createdAt: string;
  updatedAt: string;
  result?: MeetingControlCommandResult;
  error?: string;
};

const epochSeconds = () => Math.floor(Date.now() / 1000);
const nowIso = () => new Date().toISOString();

const sleep = (durationMs: number) =>
  new Promise((resolve) => setTimeout(resolve, durationMs));

async function canDeliverResult({
  commandType,
  result,
  userId,
}: MeetingControlCommand) {
  const transcript =
    commandType === MEETING_CONTROL_COMMAND_TYPES.GET_LIVE_TRANSCRIPT;
  if (
    !result ||
    (!transcript &&
      commandType !== MEETING_CONTROL_COMMAND_TYPES.GET_LIVE_STATUS)
  )
    return true;
  if ("events" in result !== transcript) return false;
  const lease = await getActiveMeetingLeaseForGuild(result.serverId);
  if (!lease || lease.meetingId !== result.meetingId || !isLeaseActive(lease))
    return false;
  if (!(await canReadLiveMeetingChannels(userId, lease))) return false;
  if (!transcript) return true;
  if (lease.status !== MEETING_STATUS.IN_PROGRESS) return false;
  return (await resolveServerMeetingArtifactAccess(result.serverId))
    .transcriptAccessEnabled;
}

async function toSnapshot(
  command: MeetingControlCommand,
): Promise<MeetingControlCommandSnapshot> {
  const canReadResult = await canDeliverResult(command);
  return {
    requestId: command.requestId,
    queueStatus: canReadResult ? command.queueStatus : "failed",
    commandType: command.commandType,
    createdAt: command.createdAt,
    updatedAt: command.updatedAt,
    result: canReadResult ? command.result : undefined,
    error: canReadResult
      ? command.error
      : "Live meeting is no longer available.",
  };
}

/** The live meeting a server command is addressed to, read once at enqueue so a late execution cannot reach a newer meeting. */
export async function resolveLiveMeetingTarget(guildId?: string) {
  if (!guildId) return undefined;
  const lease = await getActiveMeetingLeaseForGuild(guildId);
  return lease && isLeaseActive(lease)
    ? { ownerInstanceId: lease.ownerInstanceId, meetingId: lease.meetingId }
    : undefined;
}

export async function enqueueMeetingControlCommand(
  input: QueueMeetingControlCommandInput,
): Promise<MeetingControlCommand> {
  const createdAt = nowIso();
  const command: MeetingControlCommand = {
    requestId: crypto.randomUUID(),
    queueStatus: "pending",
    commandType: input.commandType,
    userId: input.userId,
    input: input.input,
    targetOwnerInstanceId: input.targetOwnerInstanceId,
    createdAt,
    updatedAt: createdAt,
    expiresAt: epochSeconds() + COMMAND_TTL_SECONDS,
  };
  await getMeetingControlCommandRepository().writeCommand(command);
  return command;
}

export async function waitForMeetingControlCommand(
  requestId: string,
  timeoutMs = DEFAULT_WAIT_TIMEOUT_MS,
): Promise<MeetingControlCommandSnapshot | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const command =
      await getMeetingControlCommandRepository().getCommand(requestId);
    if (!command) return undefined;
    if (command.queueStatus !== "pending") return toSnapshot(command);
    await sleep(WAIT_POLL_INTERVAL_MS);
  }
  const command =
    await getMeetingControlCommandRepository().getCommand(requestId);
  return command ? toSnapshot(command) : undefined;
}

export async function queueMeetingControlCommand(
  input: QueueMeetingControlCommandInput,
): Promise<MeetingControlCommandSnapshot> {
  const command = await enqueueMeetingControlCommand(input);
  const waited = await waitForMeetingControlCommand(
    command.requestId,
    input.waitTimeoutMs,
  );
  return waited ?? toSnapshot(command);
}

export async function getMeetingControlCommandForUser(
  requestId: string,
  userId: string,
): Promise<MeetingControlCommandSnapshot | undefined> {
  const command =
    await getMeetingControlCommandRepository().getCommand(requestId);
  if (!command || command.userId !== userId) return undefined;
  return toSnapshot(command);
}
