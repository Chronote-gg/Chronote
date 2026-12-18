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
  type DeletedStubPins,
  MEETING_NOT_DELETED_CONDITION,
  visibleMeeting,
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

/**
 * Newest-first query that pages until `limit` rows match. DynamoDB applies
 * `Limit` before `FilterExpression`, so one page can come back short.
 */
async function queryMeetings(
  input: QueryCommand["input"],
  limit: number | undefined,
  signal?: AbortSignal,
): Promise<MeetingHistory[]> {
  if (limit !== undefined && limit <= 0) return [];
  const items: MeetingHistory[] = [];
  let lastKey: Record<string, AttributeValue> | undefined;
  do {
    signal?.throwIfAborted();
    const remaining = limit === undefined ? undefined : limit - items.length;
    const result = await dynamoDbClient.send(
      new QueryCommand({
        ...input,
        ScanIndexForward: false,
        ExclusiveStartKey: lastKey,
        ...(remaining === undefined ? {} : { Limit: remaining }),
      }),
      { abortSignal: signal },
    );
    signal?.throwIfAborted();
    items.push(
      ...(result.Items ?? []).map((item) => unmarshall(item) as MeetingHistory),
    );
    lastKey = result.LastEvaluatedKey;
  } while (lastKey && (limit === undefined || items.length < limit));
  return limit === undefined ? items : items.slice(0, limit);
}

/** Excludes deleted stubs inside the query so a limited page stays full. */
const NOT_DELETED_FILTER = { FilterExpression: MEETING_NOT_DELETED_CONDITION };

const guildRangeQuery = (
  guildId: string,
  startTimestamp: string,
  endTimestamp: string,
): QueryCommand["input"] => ({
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
});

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
  return queryMeetings({ ...params, ...NOT_DELETED_FILTER }, limit, signal);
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
  return queryMeetings({ ...params, ...NOT_DELETED_FILTER }, limit, signal);
}

/** Includes deleted stubs, whose durations still count toward usage. */
export async function getMeetingUsageForGuildInRange(
  guildId: string,
  startTimestamp: string,
  endTimestamp: string,
  limit?: number,
  signal?: AbortSignal,
): Promise<MeetingHistory[]> {
  return queryMeetings(
    guildRangeQuery(guildId, startTimestamp, endTimestamp),
    limit,
    signal,
  );
}

export async function getMeetingsForGuildInRange(
  guildId: string,
  startTimestamp: string,
  endTimestamp: string,
  limit?: number,
  signal?: AbortSignal,
): Promise<MeetingHistory[]> {
  return queryMeetings(
    {
      ...guildRangeQuery(guildId, startTimestamp, endTimestamp),
      ...NOT_DELETED_FILTER,
    },
    limit,
    signal,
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
 * The stub put's condition: the guards `meetingDeletionRefusal` checks that
 * do not depend on the clock, plus each pinned background writer's state.
 */
export function deletedStubPutCondition(pins: DeletedStubPins) {
  const names: Record<string, string> = {
    "#finish": "finish",
    "#status": "status",
    "#repair": "publicationRepair",
    "#kind": "kind",
    "#delivery": "updateDelivery",
    "#retry": "processingRetry",
    "#render": "recordingJob",
  };
  const values: Record<string, unknown> = {
    ":starting": MEETING_STATUS.STARTING,
    ":inProgress": MEETING_STATUS.IN_PROGRESS,
    ":processing": MEETING_STATUS.PROCESSING,
    ":running": "running",
  };
  const pinned = (name: string, value: unknown, placeholder: string) => {
    if (value === undefined) return `attribute_not_exists(${name})`;
    values[placeholder] = value;
    return `${name} = ${placeholder}`;
  };
  if (pins.deliveryRevision !== undefined) names["#revision"] = "revision";
  const conditions = [
    "attribute_exists(channelId_timestamp)",
    MEETING_NOT_DELETED_CONDITION,
    "attribute_not_exists(#finish)",
    "(attribute_not_exists(#status) OR NOT (#status IN (:starting, :inProgress, :processing)))",
    "(attribute_not_exists(#repair.#kind) OR #repair.#kind <> :running)",
    pins.deliveryRevision === undefined
      ? "attribute_not_exists(#delivery)"
      : pinned("#delivery.#revision", pins.deliveryRevision, ":delivery"),
    pinned("#retry", pins.processingRetry, ":retry"),
    pinned("#render", pins.recordingJob, ":render"),
  ];
  return {
    ConditionExpression: conditions.join(" AND "),
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: marshall(values, {
      removeUndefinedValues: true,
    }),
  };
}

/**
 * Replaces the whole row with a deleted stub. Returns false when a guard or a
 * pinned background writer's state changed since the delete read the row.
 */
export async function replaceMeetingWithDeletedStub(
  stub: MeetingHistory,
  pins: DeletedStubPins,
): Promise<boolean> {
  try {
    await dynamoDbClient.send(
      new PutItemCommand({
        TableName: tableName("MeetingHistoryTable"),
        Item: marshall(stub, { removeUndefinedValues: true }),
        ...deletedStubPutCondition(pins),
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
