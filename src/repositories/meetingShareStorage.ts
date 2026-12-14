import {
  ConditionalCheckFailedException,
  DeleteItemCommand,
  GetItemCommand,
  PutItemCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import type {
  MeetingShareByMeetingRecord,
  MeetingShareRecord,
} from "../types/db";
import { dynamoDbClient, tableName } from "./dynamoClient";

const shareTable = () => tableName("MeetingShareTable");

function shareKey(guildId: string, sortKey: string) {
  return marshall({ pk: `GUILD#${guildId}`, sk: sortKey });
}

async function readShare<T>(
  guildId: string,
  sortKey: string,
): Promise<T | undefined> {
  const { Item } = await dynamoDbClient.send(
    new GetItemCommand({
      TableName: shareTable(),
      Key: shareKey(guildId, sortKey),
      ConsistentRead: true,
    }),
  );
  return Item ? (unmarshall(Item) as T) : undefined;
}

export const getMeetingShareByShareId = (guildId: string, shareId: string) =>
  readShare<MeetingShareRecord>(guildId, `SHARE#${shareId}`);

export const getMeetingShareByMeetingId = (
  guildId: string,
  meetingId: string,
) => readShare<MeetingShareByMeetingRecord>(guildId, `MEETING#${meetingId}`);

async function writeIfCurrent(write: () => Promise<unknown>) {
  try {
    await write();
    return true;
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) return false;
    throw error;
  }
}

export async function writeMeetingShare(
  record: MeetingShareRecord,
): Promise<void> {
  await dynamoDbClient.send(
    new PutItemCommand({
      TableName: shareTable(),
      Item: marshall(record, { removeUndefinedValues: true }),
    }),
  );
}

export function writeMeetingShareByMeeting(
  record: MeetingShareByMeetingRecord,
  expectedShareId: string | undefined,
) {
  const command = new PutItemCommand({
    TableName: shareTable(),
    Item: marshall(record, { removeUndefinedValues: true }),
    ConditionExpression: expectedShareId
      ? "shareId = :expected"
      : "attribute_not_exists(pk)",
    ExpressionAttributeValues: expectedShareId
      ? marshall({ ":expected": expectedShareId })
      : undefined,
  });
  return writeIfCurrent(() => dynamoDbClient.send(command));
}

export async function deleteMeetingShareByShareId(
  guildId: string,
  shareId: string,
): Promise<void> {
  await dynamoDbClient.send(
    new DeleteItemCommand({
      TableName: shareTable(),
      Key: shareKey(guildId, `SHARE#${shareId}`),
    }),
  );
}

export function deleteMeetingShareByMeetingId(
  guildId: string,
  meetingId: string,
  expectedShareId: string,
) {
  const command = new DeleteItemCommand({
    TableName: shareTable(),
    Key: shareKey(guildId, `MEETING#${meetingId}`),
    ConditionExpression: "shareId = :expected",
    ExpressionAttributeValues: marshall({ ":expected": expectedShareId }),
  });
  return writeIfCurrent(() => dynamoDbClient.send(command));
}
