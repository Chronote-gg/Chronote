import {
  DeleteItemCommand,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  type AttributeValue,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import type {
  ContactFeedbackRecord,
  FeedbackRecord,
  FeedbackTargetType,
} from "../types/db";
import { dynamoDbClient, tableName } from "./dynamoClient";

type FeedbackWindow = {
  startAt?: string;
  endAt?: string;
};

function feedbackTimeRange(
  { startAt, endAt }: FeedbackWindow,
  boundedRange: "between" | "halfOpen",
) {
  const names: Record<string, string> = {};
  const values: Record<string, string> = {};
  if (startAt || endAt) names["#createdAt"] = "createdAt";
  if (startAt) values[":startAt"] = startAt;
  if (endAt) values[":endAt"] = endAt;
  let condition = "";
  if (startAt && endAt && boundedRange === "between") {
    condition = " AND #createdAt BETWEEN :startAt AND :endAt";
  } else {
    if (startAt) condition += " AND #createdAt >= :startAt";
    if (endAt) condition += " AND #createdAt < :endAt";
  }
  return { condition, names, values };
}

// Contact Feedback Table
export async function writeContactFeedback(
  record: ContactFeedbackRecord,
): Promise<void> {
  const params = {
    TableName: tableName("ContactFeedbackTable"),
    Item: marshall(record, { removeUndefinedValues: true }),
  };
  const cmd = new PutItemCommand(params);
  await dynamoDbClient.send(cmd);
}

export async function listContactFeedback(params: {
  limit?: number;
  startAt?: string;
  endAt?: string;
}): Promise<ContactFeedbackRecord[]> {
  const range = feedbackTimeRange(params, "between");
  const query = new QueryCommand({
    TableName: tableName("ContactFeedbackTable"),
    IndexName: "TypeCreatedAtIndex",
    KeyConditionExpression: "#type = :type" + range.condition,
    ExpressionAttributeNames: { "#type": "type", ...range.names },
    ExpressionAttributeValues: marshall(
      { ":type": "contact_feedback", ...range.values },
      { removeUndefinedValues: true },
    ),
    ScanIndexForward: false,
    Limit: params.limit ?? 50,
  });
  const result = await dynamoDbClient.send(query);
  if (result.Items) {
    return result.Items.map(
      (item) => unmarshall(item) as ContactFeedbackRecord,
    );
  }
  return [];
}

export async function writeFeedback(record: FeedbackRecord): Promise<void> {
  const params = {
    TableName: tableName("FeedbackTable"),
    Item: marshall(record, { removeUndefinedValues: true }),
  };
  const command = new PutItemCommand(params);
  await dynamoDbClient.send(command);
}

export async function getFeedback(
  pk: string,
  sk: string,
): Promise<FeedbackRecord | undefined> {
  const params = {
    TableName: tableName("FeedbackTable"),
    Key: marshall({ pk, sk }),
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Item) {
    return unmarshall(result.Item) as FeedbackRecord;
  }
  return undefined;
}

export async function listFeedbackByTargetType(params: {
  targetType: FeedbackTargetType;
  limit?: number;
  startAt?: string;
  endAt?: string;
}): Promise<FeedbackRecord[]> {
  const range = feedbackTimeRange(params, "halfOpen");
  const query = new QueryCommand({
    TableName: tableName("FeedbackTable"),
    IndexName: "TargetTypeCreatedAtIndex",
    KeyConditionExpression: "#targetType = :targetType" + range.condition,
    ExpressionAttributeNames: { "#targetType": "targetType", ...range.names },
    ExpressionAttributeValues: marshall(
      { ":targetType": params.targetType, ...range.values },
      { removeUndefinedValues: true },
    ),
    ScanIndexForward: false,
    Limit: params.limit ?? 100,
  });
  const result = await dynamoDbClient.send(query);
  if (result.Items) {
    return result.Items.map((item) => unmarshall(item) as FeedbackRecord);
  }
  return [];
}

/** Deletes every rating under one feedback target that belongs to the guild. */
export async function deleteFeedbackForTarget(
  pk: string,
  guildId: string,
  signal?: AbortSignal,
): Promise<void> {
  let ExclusiveStartKey: Record<string, AttributeValue> | undefined;
  do {
    const page = await dynamoDbClient.send(
      new QueryCommand({
        TableName: tableName("FeedbackTable"),
        KeyConditionExpression: "pk = :pk",
        ExpressionAttributeValues: marshall({ ":pk": pk }),
        ExclusiveStartKey,
      }),
      { abortSignal: signal },
    );
    for (const item of page.Items ?? []) {
      const record = unmarshall(item) as FeedbackRecord;
      if (record.guildId !== guildId) continue;
      await dynamoDbClient.send(
        new DeleteItemCommand({
          TableName: tableName("FeedbackTable"),
          Key: marshall({ pk: record.pk, sk: record.sk }),
        }),
        { abortSignal: signal },
      );
    }
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
}
