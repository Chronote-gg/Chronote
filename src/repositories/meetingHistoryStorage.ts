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
import { dynamoDbClient, tableName } from "./dynamoClient";
import { isConditionalCheckFailed } from "./dynamoConditionFailure";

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
export async function writeMeetingHistory(
  history: MeetingHistory,
): Promise<void> {
  const params = {
    TableName: tableName("MeetingHistoryTable"),
    Item: marshall(history, { removeUndefinedValues: true }),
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
  return (result.Items ?? []).map((item) => unmarshall(item) as MeetingHistory);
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

export async function getMeetingsForGuildInRange(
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
  if (result.Item) {
    return unmarshall(result.Item) as MeetingHistory;
  }
  return undefined;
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
        ConditionExpression: `attribute_exists(#timestamp) AND ${accessCondition}`,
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
    ConditionExpression: "attribute_exists(#channelIdTimestamp)",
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
