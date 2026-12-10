import {
  ConditionalCheckFailedException,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";
import { config } from "../services/configService";
import type { MeetingUpdateProgress } from "../types/meetingUpdateDelivery";
import type { MeetingHistory } from "../types/db";
import { dynamoDbClient, tableName } from "./dynamoClient";
import { getMockStore } from "./mockStore";

// An uncertain attempt records an unknown past outcome and has no scheduled
// work. Retain that evidence while allowing access to be restricted.
const hasActiveDeliveryAttempt = (progress?: MeetingUpdateProgress) =>
  Boolean(progress && "attempt" in progress && progress.kind !== "uncertain");

export function canManageSavedMeetingAccess(meeting: MeetingHistory): boolean {
  const ended =
    meeting.status === "complete" ||
    meeting.status === "interrupted" ||
    meeting.status === "failed" ||
    (meeting.status == null && meeting.duration > 0);
  return (
    ended &&
    !meeting.finish &&
    !hasActiveDeliveryAttempt(meeting.updateDelivery?.progress) &&
    meeting.publicationRepair?.kind !== "running"
  );
}

function writeMockAccess(
  meeting: MeetingHistory,
  restrictedUserIds: string[] | null,
) {
  const rows = getMockStore().meetingHistoryByGuild.get(meeting.guildId);
  const row = rows?.find(
    (item) => item.channelId_timestamp === meeting.channelId_timestamp,
  );
  const version = meeting.accessVersion ?? 0;
  if (
    !row ||
    (row.accessVersion ?? 0) !== version ||
    row.status !== meeting.status ||
    !canManageSavedMeetingAccess(row)
  )
    return false;

  row.accessVersion = version + 1;
  row.restrictedUserIds = restrictedUserIds ?? undefined;
  if (restrictedUserIds !== null) {
    row.accessPublicationPaused = true;
    delete row.updateDeliveryQueue;
    delete row.updateDeliveryDueAt;
  }
  return true;
}

function accessWrite(
  meeting: MeetingHistory,
  restrictedUserIds: string[] | null,
  historyTable: string,
) {
  const { guildId, channelId_timestamp, status, accessVersion = 0 } = meeting;
  const legacy = status == null;
  const restore = restrictedUserIds === null;
  return new UpdateItemCommand({
    TableName: historyTable,
    Key: marshall({ guildId, channelId_timestamp }),
    // Do not allow a delivery claim or repair to race the access transition.
    ConditionExpression: [
      "attribute_exists(channelId_timestamp)",
      accessVersion === 0
        ? "attribute_not_exists(accessVersion)"
        : "accessVersion = :version",
      legacy
        ? "attribute_not_exists(#status) AND #duration > :zero"
        : "#status = :status",
      "attribute_not_exists(#finish)",
      "(attribute_not_exists(updateDelivery.#progress.#attempt) OR updateDelivery.#progress.#kind = :uncertain)",
      "(attribute_not_exists(publicationRepair.#kind) OR publicationRepair.#kind <> :running)",
    ].join(" AND "),
    UpdateExpression: restore
      ? "SET accessVersion = :next REMOVE restrictedUserIds"
      : "SET accessVersion = :next, restrictedUserIds = :users, accessPublicationPaused = :paused REMOVE updateDeliveryQueue, updateDeliveryDueAt",
    ExpressionAttributeNames: {
      "#status": "status",
      "#finish": "finish",
      ...(legacy ? { "#duration": "duration" } : {}),
      "#kind": "kind",
      "#progress": "progress",
      "#attempt": "attempt",
    },
    ExpressionAttributeValues: marshall(
      {
        ":version": accessVersion === 0 ? undefined : accessVersion,
        ":next": accessVersion + 1,
        ":zero": legacy ? 0 : undefined,
        ":status": status ?? undefined,
        ":running": "running",
        ":uncertain": "uncertain",
        ":users": restrictedUserIds ?? undefined,
        ":paused": restore ? undefined : true,
      },
      { removeUndefinedValues: true },
    ),
  });
}

export async function updateSavedMeetingAccess(
  meeting: MeetingHistory,
  restrictedUserIds: string[] | null,
  client = dynamoDbClient,
  historyTable = tableName("MeetingHistoryTable"),
): Promise<boolean> {
  if (!canManageSavedMeetingAccess(meeting)) return false;
  if (config.mock.enabled) return writeMockAccess(meeting, restrictedUserIds);

  try {
    await client.send(accessWrite(meeting, restrictedUserIds, historyTable));
    return true;
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return false;
    throw error;
  }
}
