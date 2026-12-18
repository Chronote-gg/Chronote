import { meetingAccessVersionCondition } from "./meetingAccessVersionCondition";
import {
  type AttributeValue,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import type {
  AccessLog,
  MeetingAccessGrant,
  MeetingHistory,
  RecordingTranscript,
} from "../types/db";
import { MEETING_STATUS } from "../types/meetingLifecycle";
import { dynamoDbClient, tableName } from "./dynamoClient";
import { isConditionalCheckFailed } from "./dynamoConditionFailure";
import {
  MEETING_NOT_DELETED_CONDITION,
  visibleMeeting,
  visibleMeetings,
} from "../utils/meetingDeletion";

// Write to AccessLog Table
export async function writeAccessLog(accessLog: AccessLog): Promise<void> {
  const params = {
    TableName: tableName("AccessLogsTable"),
    Item: marshall(accessLog),
  };
  const command = new PutItemCommand(params);
  await dynamoDbClient.send(command);
}

// Read from AccessLog Table
export async function getAccessLog(
  accessLogID: string,
): Promise<AccessLog | undefined> {
  const params = {
    TableName: tableName("AccessLogsTable"),
    Key: marshall({ AccessLogID: accessLogID }),
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Item) {
    return unmarshall(result.Item) as AccessLog;
  }
  return undefined;
}

// Write to RecordingTranscript Table
export async function writeRecordingTranscript(
  recordingTranscript: RecordingTranscript,
): Promise<void> {
  const params = {
    TableName: tableName("RecordingTranscriptTable"),
    Item: marshall(recordingTranscript),
  };
  const command = new PutItemCommand(params);
  await dynamoDbClient.send(command);
}

// Read from RecordingTranscript Table
export async function getRecordingTranscript(
  meetingID: string,
): Promise<RecordingTranscript | undefined> {
  const params = {
    TableName: tableName("RecordingTranscriptTable"),
    Key: marshall({ MeetingID: meetingID }),
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Item) {
    return unmarshall(result.Item) as RecordingTranscript;
  }
  return undefined;
}

// Meeting History operations
/** Creates a row; never overwrites one, so it cannot put content back onto a deleted stub. */
export async function writeMeetingHistory(
  history: MeetingHistory,
): Promise<void> {
  const params = {
    TableName: tableName("MeetingHistoryTable"),
    Item: marshall(history, { removeUndefinedValues: true }),
    ConditionExpression: "attribute_not_exists(channelId_timestamp)",
  };
  const command = new PutItemCommand(params);
  await dynamoDbClient.send(command);
}

async function queryRecentMeetings(
  params: QueryCommand["input"],
  limit: number,
  signal?: AbortSignal,
): Promise<MeetingHistory[]> {
  const command = new QueryCommand({
    ...params,
    ScanIndexForward: false,
    Limit: limit,
  });
  const result = await dynamoDbClient.send(command, { abortSignal: signal });
  signal?.throwIfAborted();
  return visibleMeetings(
    (result.Items ?? []).map((item) => unmarshall(item) as MeetingHistory),
  );
}

export async function getRecentMeetingsForChannel(
  guildId: string,
  channelId: string,
  limit: number = 5,
  signal?: AbortSignal,
): Promise<MeetingHistory[]> {
  signal?.throwIfAborted();
  const params = {
    TableName: tableName("MeetingHistoryTable"),
    ConsistentRead: true,
    KeyConditionExpression:
      "guildId = :guildId AND begins_with(channelId_timestamp, :channelId)",
    ExpressionAttributeValues: marshall({
      ":guildId": guildId,
      ":channelId": `${channelId}#`,
    }),
  };
  return queryRecentMeetings(params, limit, signal);
}

export async function getRecentMeetingsForGuild(
  guildId: string,
  limit: number = 10,
  signal?: AbortSignal,
): Promise<MeetingHistory[]> {
  signal?.throwIfAborted();
  const params = {
    TableName: tableName("MeetingHistoryTable"),
    IndexName: "GuildTimestampIndex",
    KeyConditionExpression: "guildId = :guildId",
    ExpressionAttributeValues: marshall({
      ":guildId": guildId,
    }),
  };
  return queryRecentMeetings(params, limit, signal);
}

/** Includes deleted stubs, whose durations still count toward usage. */
export async function getMeetingUsageForGuildInRange(
  guildId: string,
  startTimestamp: string,
  endTimestamp: string,
  limit?: number,
  signal?: AbortSignal,
): Promise<MeetingHistory[]> {
  if (limit !== undefined && limit <= 0) return [];

  const items: MeetingHistory[] = [];
  let lastKey: Record<string, AttributeValue> | undefined;

  do {
    signal?.throwIfAborted();
    const remaining = limit === undefined ? undefined : limit - items.length;
    const params = {
      TableName: tableName("MeetingHistoryTable"),
      IndexName: "GuildTimestampIndex",
      KeyConditionExpression:
        "guildId = :guildId AND #timestamp BETWEEN :start AND :end",
      ExpressionAttributeNames: { "#timestamp": "timestamp" },
      ExpressionAttributeValues: marshall({
        ":guildId": guildId,
        ":start": startTimestamp,
        ":end": endTimestamp,
      }),
      ExclusiveStartKey: lastKey,
      ScanIndexForward: false,
      ...(remaining !== undefined && remaining > 0 ? { Limit: remaining } : {}),
    };
    const command = new QueryCommand(params);
    const result = await dynamoDbClient.send(command, { abortSignal: signal });
    signal?.throwIfAborted();
    if (result.Items) {
      items.push(
        ...result.Items.map((item) => unmarshall(item) as MeetingHistory),
      );
    }
    lastKey = result.LastEvaluatedKey;
  } while (lastKey && (limit === undefined || items.length < limit));

  return limit === undefined ? items : items.slice(0, limit);
}

export async function getMeetingsForGuildInRange(
  guildId: string,
  startTimestamp: string,
  endTimestamp: string,
  limit?: number,
  signal?: AbortSignal,
): Promise<MeetingHistory[]> {
  return visibleMeetings(
    await getMeetingUsageForGuildInRange(
      guildId,
      startTimestamp,
      endTimestamp,
      limit,
      signal,
    ),
  );
}

export async function getMeetingHistory(
  guildId: string,
  channelId_timestamp: string,
  signal?: AbortSignal,
): Promise<MeetingHistory | undefined> {
  signal?.throwIfAborted();
  const params = {
    TableName: tableName("MeetingHistoryTable"),
    Key: marshall({ guildId, channelId_timestamp }),
    ConsistentRead: true,
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command, { abortSignal: signal });
  signal?.throwIfAborted();
  return result.Item
    ? visibleMeeting(unmarshall(result.Item) as MeetingHistory)
    : undefined;
}

export async function updateMeetingTags(
  guildId: string,
  channelId_timestamp: string,
  tags: string[],
  expectedAccessVersion: number,
): Promise<boolean> {
  const names = { "#timestamp": "channelId_timestamp", "#tags": "tags" };
  const values = { ":tags": tags };
  const accessCondition = meetingAccessVersionCondition(
    expectedAccessVersion,
    names,
    values,
  );
  try {
    await dynamoDbClient.send(
      new UpdateItemCommand({
        TableName: tableName("MeetingHistoryTable"),
        Key: marshall({ guildId, channelId_timestamp }),
        UpdateExpression: "SET #tags = :tags",
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: marshall(values),
        ConditionExpression: `attribute_exists(#timestamp) AND ${MEETING_NOT_DELETED_CONDITION} AND ${accessCondition}`,
      }),
    );
    return true;
  } catch (error) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

export async function updateMeetingAccessGrants(params: {
  guildId: string;
  channelId_timestamp: string;
  accessGrants: MeetingAccessGrant[];
}): Promise<boolean> {
  const now = new Date().toISOString();
  const request: UpdateItemCommand["input"] = {
    TableName: tableName("MeetingHistoryTable"),
    Key: marshall({
      guildId: params.guildId,
      channelId_timestamp: params.channelId_timestamp,
    }),
    UpdateExpression:
      "SET #accessGrants = :accessGrants, #updatedAt = :updatedAt",
    ConditionExpression: `attribute_exists(#channelIdTimestamp) AND ${MEETING_NOT_DELETED_CONDITION}`,
    ExpressionAttributeNames: {
      "#accessGrants": "accessGrants",
      "#updatedAt": "updatedAt",
      "#channelIdTimestamp": "channelId_timestamp",
    },
    ExpressionAttributeValues: marshall(
      {
        ":accessGrants": params.accessGrants,
        ":updatedAt": now,
      },
      { removeUndefinedValues: true },
    ),
  };
  try {
    await dynamoDbClient.send(new UpdateItemCommand(request));
    return true;
  } catch (error) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

/**
 * Replaces the whole row with a deleted stub, re-checking the same guards the
 * delete service checked on read. Returns false when a guard now refuses.
 */
export async function replaceMeetingWithDeletedStub(
  stub: MeetingHistory,
  observedDeliveryRevision: string | undefined,
): Promise<boolean> {
  // A delivery claimed after the read changes the revision and fails the put.
  const delivery =
    observedDeliveryRevision === undefined
      ? "attribute_not_exists(#delivery)"
      : "#delivery.#revision = :deliveryRevision";
  try {
    await dynamoDbClient.send(
      new PutItemCommand({
        TableName: tableName("MeetingHistoryTable"),
        Item: marshall(stub, { removeUndefinedValues: true }),
        ConditionExpression: [
          "attribute_exists(channelId_timestamp)",
          MEETING_NOT_DELETED_CONDITION,
          "attribute_not_exists(#finish)",
          "(attribute_not_exists(#status) OR NOT (#status IN (:starting, :inProgress, :processing)))",
          "(attribute_not_exists(#repair.#kind) OR #repair.#kind <> :running)",
          delivery,
        ].join(" AND "),
        ExpressionAttributeNames: {
          "#finish": "finish",
          "#status": "status",
          "#repair": "publicationRepair",
          "#kind": "kind",
          "#delivery": "updateDelivery",
          ...(observedDeliveryRevision === undefined
            ? {}
            : { "#revision": "revision" }),
        },
        ExpressionAttributeValues: marshall(
          {
            ":starting": MEETING_STATUS.STARTING,
            ":inProgress": MEETING_STATUS.IN_PROGRESS,
            ":processing": MEETING_STATUS.PROCESSING,
            ":running": "running",
            ":deliveryRevision": observedDeliveryRevision,
          },
          { removeUndefinedValues: true },
        ),
      }),
    );
    return true;
  } catch (error) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

/** Reads a row including a deleted stub. Only the delete flow needs this. */
export async function getMeetingHistoryIncludingDeleted(
  guildId: string,
  channelId_timestamp: string,
): Promise<MeetingHistory | undefined> {
  const result = await dynamoDbClient.send(
    new GetItemCommand({
      TableName: tableName("MeetingHistoryTable"),
      Key: marshall({ guildId, channelId_timestamp }),
      ConsistentRead: true,
    }),
  );
  return result.Item ? (unmarshall(result.Item) as MeetingHistory) : undefined;
}
