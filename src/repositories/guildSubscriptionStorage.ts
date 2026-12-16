import {
  type AttributeValue,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  ScanCommand,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { z } from "zod";
import { config } from "../services/configService";
import type {
  EntitlementGrant,
  EntitlementGrantStatus,
  GuildSubscription,
} from "../types/db";
import { getMockStore } from "./mockStore";
import { dynamoDbClient, tableName } from "./dynamoClient";
import { isConditionalCheckFailed } from "./dynamoConditionFailure";
import { subscriptionRevisionFields } from "./billingTransactionItems";

export async function scanGuildSubscriptionPage(
  cursor?: string,
): Promise<{ guildIds: string[]; cursor?: string }> {
  if (config.mock.enabled) {
    const keys = [...getMockStore().subscriptions.keys()]
      .sort()
      .filter((key) => !cursor || key > cursor)
      .slice(0, 100);
    return {
      guildIds: keys.filter((key) => /^\d{17,20}$/.test(key)),
      cursor: keys.length === 100 ? keys.at(-1) : undefined,
    };
  }
  const result = await dynamoDbClient.send(
    new ScanCommand({
      TableName: tableName("GuildSubscriptionTable"),
      ConsistentRead: true,
      Limit: 100,
      ProjectionExpression: "guildId",
      ExclusiveStartKey: cursor
        ? marshall({ guildId: z.string().min(1).parse(cursor) })
        : undefined,
    }),
  );
  const guildIds = (result.Items ?? [])
    .map((item) => z.string().parse(unmarshall(item).guildId))
    .filter((key) => /^\d{17,20}$/.test(key));
  return {
    guildIds,
    cursor: result.LastEvaluatedKey
      ? z.string().parse(unmarshall(result.LastEvaluatedKey).guildId)
      : undefined,
  };
}

// Guild Subscription Table
export async function writeGuildSubscription(
  subscription: GuildSubscription,
): Promise<void> {
  const params = {
    TableName: tableName("GuildSubscriptionTable"),
    Item: marshall(subscription, { removeUndefinedValues: true }),
  };
  const command = new PutItemCommand(params);
  await dynamoDbClient.send(command);
}

export async function getGuildSubscription(
  guildId: string,
): Promise<GuildSubscription | undefined> {
  const params = {
    TableName: tableName("GuildSubscriptionTable"),
    Key: marshall({ guildId }),
    ConsistentRead: true,
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Item) {
    return unmarshall(result.Item) as GuildSubscription;
  }
  return undefined;
}

export async function compareAndWriteGuildSubscription(
  subscription: GuildSubscription,
  expected: GuildSubscription | undefined,
): Promise<boolean> {
  const { conditions, names, values } = subscriptionRevisionFields(expected);

  try {
    await dynamoDbClient.send(
      new PutItemCommand({
        TableName: tableName("GuildSubscriptionTable"),
        Item: marshall(subscription, { removeUndefinedValues: true }),
        ConditionExpression: conditions.join(" AND "),
        ExpressionAttributeNames: names,
        ...(Object.keys(values).length
          ? { ExpressionAttributeValues: marshall(values) }
          : {}),
      }),
    );
    return true;
  } catch (error) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

// Entitlement Grant Table
export async function writeEntitlementGrant(
  grant: EntitlementGrant,
): Promise<void> {
  const params = {
    TableName: tableName("EntitlementGrantTable"),
    Item: marshall(grant, { removeUndefinedValues: true }),
  };
  const command = new PutItemCommand(params);
  await dynamoDbClient.send(command);
}

export async function getEntitlementGrant(
  grantId: string,
): Promise<EntitlementGrant | undefined> {
  const params = {
    TableName: tableName("EntitlementGrantTable"),
    Key: marshall({ grantId }),
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Item) {
    return unmarshall(result.Item) as EntitlementGrant;
  }
  return undefined;
}

export async function listEntitlementGrants(params?: {
  guildId?: string;
  status?: EntitlementGrantStatus;
  limit?: number;
}): Promise<EntitlementGrant[]> {
  return params?.guildId
    ? queryEntitlementGrantsByGuild({ ...params, guildId: params.guildId })
    : scanEntitlementGrants(params);
}

function applyEntitlementGrantLimit(
  items: EntitlementGrant[],
  limit?: number,
): EntitlementGrant[] {
  return limit ? items.slice(0, limit) : items;
}

function remainingEntitlementGrantLimit(
  items: EntitlementGrant[],
  limit?: number,
): number | undefined {
  return limit ? limit - items.length : undefined;
}

function unmarshallEntitlementGrantItems(
  items?: Record<string, AttributeValue>[],
): EntitlementGrant[] {
  return (items ?? []).map((item) => unmarshall(item) as EntitlementGrant);
}

async function queryEntitlementGrantsByGuild(params: {
  guildId: string;
  status?: EntitlementGrantStatus;
  limit?: number;
}): Promise<EntitlementGrant[]> {
  const items: EntitlementGrant[] = [];
  const expressionAttributeNames: Record<string, string> = {
    "#guildId": "guildId",
  };
  const expressionAttributeValues: Record<string, AttributeValue> = marshall({
    ":guildId": params.guildId,
    ...(params.status ? { ":status": params.status } : {}),
  });
  let exclusiveStartKey: Record<string, AttributeValue> | undefined;
  do {
    const command = new QueryCommand({
      TableName: tableName("EntitlementGrantTable"),
      IndexName: "GuildIdIndex",
      KeyConditionExpression: "#guildId = :guildId",
      ...(params.status
        ? {
            FilterExpression: "#status = :status",
            ExpressionAttributeNames: {
              ...expressionAttributeNames,
              "#status": "status",
            },
          }
        : { ExpressionAttributeNames: expressionAttributeNames }),
      ExpressionAttributeValues: expressionAttributeValues,
      ExclusiveStartKey: exclusiveStartKey,
      Limit: remainingEntitlementGrantLimit(items, params.limit),
    });
    const result = await dynamoDbClient.send(command);
    items.push(...unmarshallEntitlementGrantItems(result.Items));
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey && (!params.limit || items.length < params.limit));
  return applyEntitlementGrantLimit(items, params.limit);
}

async function scanEntitlementGrants(params?: {
  status?: EntitlementGrantStatus;
  limit?: number;
}): Promise<EntitlementGrant[]> {
  const items: EntitlementGrant[] = [];
  const expressionAttributeNames: Record<string, string> = {};
  let expressionAttributeValues: Record<string, AttributeValue> | undefined;
  let filterExpression: string | undefined;
  if (params?.status) {
    expressionAttributeNames["#status"] = "status";
    expressionAttributeValues = marshall({ ":status": params.status });
    filterExpression = "#status = :status";
  }
  let exclusiveStartKey: Record<string, AttributeValue> | undefined;
  do {
    const command = new ScanCommand({
      TableName: tableName("EntitlementGrantTable"),
      FilterExpression: filterExpression,
      ExpressionAttributeNames: Object.keys(expressionAttributeNames).length
        ? expressionAttributeNames
        : undefined,
      ExpressionAttributeValues: expressionAttributeValues,
      ExclusiveStartKey: exclusiveStartKey,
      Limit: remainingEntitlementGrantLimit(items, params?.limit),
    });
    const result = await dynamoDbClient.send(command);
    items.push(...unmarshallEntitlementGrantItems(result.Items));
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (
    exclusiveStartKey &&
    (!params?.limit || items.length < params.limit)
  );
  return applyEntitlementGrantLimit(items, params?.limit);
}

export async function listActiveEntitlementGrantsForGuild(
  guildId: string,
): Promise<EntitlementGrant[]> {
  return listEntitlementGrants({ guildId, status: "active" });
}

export async function revokeEntitlementGrant(params: {
  grantId: string;
  revokedAt: string;
  revokedBy: string;
  revocationReason: string;
  autoRevokedByStripeSubscriptionId?: string;
}): Promise<void> {
  const expressionAttributeNames: Record<string, string> = {
    "#status": "status",
    "#updatedAt": "updatedAt",
    "#updatedBy": "updatedBy",
    "#revokedAt": "revokedAt",
    "#revokedBy": "revokedBy",
    "#revocationReason": "revocationReason",
  };
  const values = {
    ":status": "revoked",
    ":activeStatus": "active",
    ":updatedAt": params.revokedAt,
    ":updatedBy": params.revokedBy,
    ":revokedAt": params.revokedAt,
    ":revokedBy": params.revokedBy,
    ":revocationReason": params.revocationReason,
    ...(params.autoRevokedByStripeSubscriptionId
      ? {
          ":autoRevokedByStripeSubscriptionId":
            params.autoRevokedByStripeSubscriptionId,
        }
      : {}),
  };
  let updateExpression =
    "SET #status = :status, #updatedAt = :updatedAt, #updatedBy = :updatedBy, #revokedAt = :revokedAt, #revokedBy = :revokedBy, #revocationReason = :revocationReason";
  if (params.autoRevokedByStripeSubscriptionId) {
    expressionAttributeNames["#autoRevokedByStripeSubscriptionId"] =
      "autoRevokedByStripeSubscriptionId";
    updateExpression +=
      ", #autoRevokedByStripeSubscriptionId = :autoRevokedByStripeSubscriptionId";
  }
  const command = new UpdateItemCommand({
    TableName: tableName("EntitlementGrantTable"),
    Key: marshall({ grantId: params.grantId }),
    UpdateExpression: updateExpression,
    ConditionExpression:
      "attribute_exists(grantId) AND #status = :activeStatus",
    ExpressionAttributeNames: expressionAttributeNames,
    ExpressionAttributeValues: marshall(values, {
      removeUndefinedValues: true,
    }),
  });
  try {
    await dynamoDbClient.send(command);
  } catch (error) {
    if (isConditionalCheckFailed(error)) return;
    throw error;
  }
}
