import {
  ConditionalCheckFailedException,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";
import { config } from "../services/configService";
import type { MeetingHistory } from "../types/db";
import { dynamoDbClient, tableName } from "./dynamoClient";
import { getMockStore } from "./mockStore";

const hasDeliveryAttempt = (meeting: MeetingHistory) =>
  Boolean(
    meeting.updateDelivery && "attempt" in meeting.updateDelivery.progress,
  );

export function canManageSavedMeetingAccess(meeting: MeetingHistory): boolean {
  const ended =
    meeting.status === "complete" ||
    meeting.status === "interrupted" ||
    meeting.status === "failed" ||
    (meeting.status == null && meeting.duration > 0);
  return (
    ended &&
    !meeting.finish &&
    !hasDeliveryAttempt(meeting) &&
    meeting.publicationRepair?.kind !== "running"
  );
}

export async function updateSavedMeetingAccess(
  meeting: MeetingHistory,
  restrictedUserIds: string[] | null,
  client = dynamoDbClient,
  historyTable = tableName("MeetingHistoryTable"),
): Promise<boolean> {
  const { guildId, channelId_timestamp, status, accessVersion = 0 } = meeting;
  if (!canManageSavedMeetingAccess(meeting)) return false;

  if (config.mock.enabled) {
    const rows = getMockStore().meetingHistoryByGuild.get(guildId);
    const row = rows?.find(
      (item) => item.channelId_timestamp === channelId_timestamp,
    );
    if (
      !row ||
      (row.accessVersion ?? 0) !== accessVersion ||
      row.status !== status ||
      !canManageSavedMeetingAccess(row)
    )
      return false;
    row.accessVersion = accessVersion + 1;
    row.restrictedUserIds = restrictedUserIds ?? undefined;
    if (restrictedUserIds) {
      delete row.updateDeliveryQueue;
      delete row.updateDeliveryDueAt;
    }
    return true;
  }

  const versionCondition =
    accessVersion === 0
      ? "attribute_not_exists(accessVersion)"
      : "accessVersion = :version";
  const statusCondition =
    status == null
      ? "attribute_not_exists(#status) AND #duration > :zero"
      : "#status = :status";
  try {
    await client.send(
      new UpdateItemCommand({
        TableName: historyTable,
        Key: marshall({ guildId, channelId_timestamp }),
        // Do not allow a delivery claim or repair to race the access transition.
        ConditionExpression: [
          "attribute_exists(channelId_timestamp)",
          versionCondition,
          statusCondition,
          "attribute_not_exists(#finish)",
          "attribute_not_exists(updateDelivery.#progress.#attempt)",
          "(attribute_not_exists(publicationRepair.#kind) OR publicationRepair.#kind <> :running)",
        ].join(" AND "),
        UpdateExpression: restrictedUserIds
          ? "SET accessVersion = :next, restrictedUserIds = :users REMOVE updateDeliveryQueue, updateDeliveryDueAt"
          : "SET accessVersion = :next REMOVE restrictedUserIds",
        ExpressionAttributeNames: {
          "#status": "status",
          "#finish": "finish",
          ...(status == null ? { "#duration": "duration" } : {}),
          "#kind": "kind",
          // DynamoDB reserves progress.
          "#progress": "progress",
          "#attempt": "attempt",
        },
        ExpressionAttributeValues: marshall(
          {
            ":version": accessVersion === 0 ? undefined : accessVersion,
            ":next": accessVersion + 1,
            ":zero": status == null ? 0 : undefined,
            ":status": status ?? undefined,
            ":running": "running",
            ":users": restrictedUserIds ?? undefined,
          },
          { removeUndefinedValues: true },
        ),
      }),
    );
    return true;
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return false;
    throw error;
  }
}
