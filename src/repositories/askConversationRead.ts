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

export async function listAskMessages(
  userId: string,
  guildId: string,
  conversationId: string,
): Promise<AskMessageRecord[]> {
  const pk = `USER#${userId}#GUILD#${guildId}`;
  const params = {
    TableName: tableName("AskConversationTable"),
    ConsistentRead: true,
    KeyConditionExpression: "pk = :pk and begins_with(sk, :prefix)",
    ExpressionAttributeValues: marshall({
      ":pk": pk,
      ":prefix": `MSG#${conversationId}#`,
    }),
  };
  const messages: AskMessageRecord[] = [];
  let cursor: Record<string, AttributeValue> | undefined;
  do {
    const result = await dynamoDbClient.send(
      new QueryCommand({ ...params, ExclusiveStartKey: cursor }),
    );
    messages.push(
      ...(result.Items ?? []).map(
        (item) => unmarshall(item) as AskMessageRecord,
      ),
    );
    cursor = result.LastEvaluatedKey;
  } while (cursor);
  return messages;
}
