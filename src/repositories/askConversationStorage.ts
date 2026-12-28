import {
  DeleteItemCommand,
  GetItemCommand,
  paginateQuery,
  PutItemCommand,
  QueryCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import type {
  AskConversationRecord,
  AskConversationShareRecord,
  AskMessageRecord,
} from "../types/db";
import { dynamoDbClient, tableName } from "./dynamoClient";

function buildAskPartitionKey(userId: string, guildId: string) {
  return `USER#${userId}#GUILD#${guildId}`;
}

function buildAskSharePartitionKey(guildId: string) {
  return `GUILD#${guildId}`;
}

export async function listAskConversations(
  userId: string,
  guildId: string,
): Promise<AskConversationRecord[]> {
  const pk = buildAskPartitionKey(userId, guildId);
  const params = {
    TableName: tableName("AskConversationTable"),
    KeyConditionExpression: "pk = :pk and begins_with(sk, :prefix)",
    ExpressionAttributeValues: marshall({
      ":pk": pk,
      ":prefix": "CONV#",
    }),
  };
  const conversations: AskConversationRecord[] = [];
  for await (const page of paginateQuery({ client: dynamoDbClient }, params)) {
    for (const item of page.Items ?? [])
      conversations.push(unmarshall(item) as AskConversationRecord);
  }
  return conversations;
}

function askRecordPut(
  record: AskConversationRecord | AskMessageRecord | AskConversationShareRecord,
) {
  return new PutItemCommand({
    TableName: tableName("AskConversationTable"),
    Item: marshall(record, { removeUndefinedValues: true }),
  });
}

export async function writeAskConversation(
  record: AskConversationRecord,
): Promise<void> {
  await dynamoDbClient.send(askRecordPut(record));
}

export async function writeAskMessage(record: AskMessageRecord): Promise<void> {
  await dynamoDbClient.send(askRecordPut(record));
}

export async function listAskConversationShares(
  guildId: string,
): Promise<AskConversationShareRecord[]> {
  const pk = buildAskSharePartitionKey(guildId);
  const params = {
    TableName: tableName("AskConversationTable"),
    KeyConditionExpression: "pk = :pk and begins_with(sk, :prefix)",
    ExpressionAttributeValues: marshall({
      ":pk": pk,
      ":prefix": "SHARE#",
    }),
  };
  const command = new QueryCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Items) {
    return result.Items.map(
      (item) => unmarshall(item) as AskConversationShareRecord,
    );
  }
  return [];
}

export async function getAskConversationShare(
  guildId: string,
  conversationId: string,
): Promise<AskConversationShareRecord | undefined> {
  const pk = buildAskSharePartitionKey(guildId);
  const sk = `SHARE#${conversationId}`;
  const params = {
    TableName: tableName("AskConversationTable"),
    Key: marshall({ pk, sk }),
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Item) {
    return unmarshall(result.Item) as AskConversationShareRecord;
  }
  return undefined;
}

export async function writeAskConversationShare(
  record: AskConversationShareRecord,
): Promise<void> {
  await dynamoDbClient.send(askRecordPut(record));
}

export async function deleteAskConversationShare(
  guildId: string,
  conversationId: string,
): Promise<void> {
  const pk = buildAskSharePartitionKey(guildId);
  const sk = `SHARE#${conversationId}`;
  const params = {
    TableName: tableName("AskConversationTable"),
    Key: marshall({ pk, sk }),
  };
  const command = new DeleteItemCommand(params);
  await dynamoDbClient.send(command);
}
