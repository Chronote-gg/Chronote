import { QueryCommand, type QueryCommandInput } from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import type { MeetingHistory, MeetingUserIndexRecord } from "../types/db";
import type {
  MeetingBrowsePage,
  MeetingBrowsePageOptions,
} from "../types/meetingBrowse";
import { dynamoDbClient, tableName } from "./dynamoClient";
import { MEETING_NOT_DELETED_CONDITION } from "../utils/meetingDeletion";

type HistoryPointer = Pick<
  MeetingHistory,
  "guildId" | "channelId_timestamp" | "timestamp" | "meetingId"
>;

async function readTimestampPage(
  query: QueryCommandInput,
  options: MeetingBrowsePageOptions,
) {
  options.signal?.throwIfAborted();
  if (!Number.isInteger(options.limit) || options.limit <= 0)
    throw new Error("Page limit must be a positive integer");
  const result = await dynamoDbClient.send(
    new QueryCommand({
      ...query,
      Limit: options.limit,
      ExclusiveStartKey: options.cursor,
      ScanIndexForward: false,
    }),
    { abortSignal: options.signal },
  );
  options.signal?.throwIfAborted();
  return result;
}
export async function getMeetingHistoryTimestampPage(
  guildId: string,
  options: MeetingBrowsePageOptions,
): Promise<MeetingBrowsePage<HistoryPointer>> {
  const query: QueryCommandInput = {
    TableName: tableName("MeetingHistoryTable"),
    IndexName: "GuildTimestampIndex",
    // Only the strongly consistent lookup can supply meeting content or grants.
    ProjectionExpression: "guildId, channelId_timestamp, #timestamp, meetingId",
    KeyConditionExpression:
      "guildId = :guildId AND #timestamp BETWEEN :start AND :end",
    // DynamoDB applies Limit before this filter, so keep reading until the
    // page is full; each read asks only for what is still missing, so the
    // last read's LastEvaluatedKey is the exact cursor after the page.
    FilterExpression: MEETING_NOT_DELETED_CONDITION,
    ExpressionAttributeNames: { "#timestamp": "timestamp" },
    ExpressionAttributeValues: marshall({
      ":guildId": guildId,
      ":start": options.startTimestamp,
      ":end": options.endTimestamp,
    }),
  };
  const items: MeetingBrowsePage<HistoryPointer>["items"] = [];
  let cursor = options.cursor;
  do {
    const result = await readTimestampPage(query, {
      ...options,
      cursor,
      limit: options.limit - items.length,
    });
    items.push(
      ...(result.Items ?? []).map((item) => ({
        record: unmarshall(item) as HistoryPointer,
        cursorAfter: {
          guildId: item.guildId,
          timestamp: item.timestamp,
          channelId_timestamp: item.channelId_timestamp,
        },
      })),
    );
    cursor = result.LastEvaluatedKey;
  } while (cursor && items.length < options.limit);
  return { items, nextCursor: cursor };
}
export async function getMeetingUserIndexTimestampPage(
  principal: string,
  options: MeetingBrowsePageOptions,
): Promise<MeetingBrowsePage<MeetingUserIndexRecord>> {
  const result = await readTimestampPage(
    {
      TableName: tableName("MeetingUserIndexTable"),
      KeyConditionExpression:
        "userId = :userId AND userTimestamp BETWEEN :start AND :end",
      ExpressionAttributeValues: marshall({
        ":userId": principal,
        ":start": `${options.startTimestamp}#`,
        ":end": `${options.endTimestamp}#\uffff`,
      }),
    },
    options,
  );
  return {
    items: (result.Items ?? []).map((item) => ({
      record: unmarshall(item) as MeetingUserIndexRecord,
      cursorAfter: { userId: item.userId, userTimestamp: item.userTimestamp },
    })),
    nextCursor: result.LastEvaluatedKey,
  };
}
