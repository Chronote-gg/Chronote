import {
  GetItemCommand,
  QueryCommand,
  type AttributeValue,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import type { AskConversationRecord, AskMessageRecord } from "../types/db";
import { dynamoDbClient, tableName } from "./dynamoClient";

export async function getAskConversation(
  userId: string,
  guildId: string,
  conversationId: string,
): Promise<AskConversationRecord | undefined> {
  const pk = `USER#${userId}#GUILD#${guildId}`;
  const sk = `CONV#${conversationId}`;
  const params = {
    TableName: tableName("AskConversationTable"),
    Key: marshall({ pk, sk }),
    ConsistentRead: true,
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Item) {
    return unmarshall(result.Item) as AskConversationRecord;
  }
  return undefined;
}

type AskMessageSources = Pick<
  AskMessageRecord,
  "sourceMeetingIds" | "sourceMeetings" | "citations"
>;

async function queryAskMessages<T extends AskMessageSources>(
  userId: string,
  guildId: string,
  conversationId: string,
  projection?: string,
): Promise<T[]> {
  const pk = `USER#${userId}#GUILD#${guildId}`;
  const params = {
    TableName: tableName("AskConversationTable"),
    ConsistentRead: true,
    ...(projection ? { ProjectionExpression: projection } : {}),
    KeyConditionExpression: "pk = :pk and begins_with(sk, :prefix)",
    ExpressionAttributeValues: marshall({
      ":pk": pk,
      ":prefix": `MSG#${conversationId}#`,
    }),
  };
  const messages: T[] = [];
  let cursor: Record<string, AttributeValue> | undefined;
  do {
    const result = await dynamoDbClient.send(
      new QueryCommand({ ...params, ExclusiveStartKey: cursor }),
    );
    messages.push(...(result.Items ?? []).map((item) => unmarshall(item) as T));
    cursor = result.LastEvaluatedKey;
  } while (cursor);
  return messages;
}

export const listAskMessages = (
  userId: string,
  guildId: string,
  conversationId: string,
) => queryAskMessages<AskMessageRecord>(userId, guildId, conversationId);

export const listAskMessageSources = (
  userId: string,
  guildId: string,
  conversationId: string,
) =>
  queryAskMessages<AskMessageSources>(
    userId,
    guildId,
    conversationId,
    "sourceMeetingIds, sourceMeetings, citations",
  );
