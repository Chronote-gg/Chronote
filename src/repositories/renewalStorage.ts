import {
  GetItemCommand,
  QueryCommand,
  TransactWriteItemsCommand,
  TransactionCanceledException,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  billingChangeControlKey,
  billingChangeOperationKey,
  isBillingChangeComplete,
  parseChangeUsage,
  type BillingChangeClaim,
  type BillingChangeWrite,
} from "../types/billingChange";
import type { GuildSubscription } from "../types/db";
import {
  isRenewalComplete,
  renewalControlKey,
  renewalOperationKey,
  type RenewalOperation,
} from "../types/renewal";
import {
  RENEWAL_RECOVERY_DUE_INDEX,
  readRenewalRecoveryCursor,
  renewalRecoveryCurrentKey,
  renewalRecoveryCursorSchema,
  renewalRecoveryKey,
  renewalRecoveryNextCheck,
  writeRenewalRecoveryCursor,
  type RenewalRecovery,
  type RenewalRecoveryPointer,
} from "../types/renewalRecovery";
import { dynamoDbClient, tableName } from "./dynamoClient";
import {
  purchaseRecordKey,
  subscriptionRevisionFence,
  historicalRevisionFence,
  renewalRecoveryFence,
  offerUsagePut,
  offerAuthorityFences,
} from "./billingTransactionItems";

export async function readRenewalRecord(
  key: string,
): Promise<Record<string, unknown> | undefined> {
  const result = await dynamoDbClient.send(
    new GetItemCommand({
      TableName: tableName("GuildSubscriptionTable"),
      Key: marshall({ guildId: key }),
      ConsistentRead: true,
    }),
  );
  return result.Item ? unmarshall(result.Item) : undefined;
}

async function transactRenewalRecords(
  items: ConstructorParameters<
    typeof TransactWriteItemsCommand
  >[0]["TransactItems"],
): Promise<boolean> {
  try {
    await dynamoDbClient.send(
      new TransactWriteItemsCommand({ TransactItems: items }),
    );
    return true;
  } catch (error) {
    if (
      error instanceof TransactionCanceledException &&
      error.CancellationReasons?.some(
        (reason) =>
          reason.Code === "ConditionalCheckFailed" ||
          reason.Code === "TransactionConflict",
      ) &&
      error.CancellationReasons.every(
        (reason) =>
          reason.Code === "None" ||
          reason.Code === "ConditionalCheckFailed" ||
          reason.Code === "TransactionConflict",
      )
    )
      return false;
    throw error;
  }
}

export async function claimRenewalOperation(
  operation: RenewalOperation,
  expected: GuildSubscription,
): Promise<boolean> {
  const table = tableName("GuildSubscriptionTable");
  const conditions = [
    "attribute_exists(guildId)",
    "#stripeSubscriptionId = :subscriptionId",
  ];
  const names: Record<string, string> = {
    "#stripeSubscriptionId": "stripeSubscriptionId",
    "#stripeSyncRevision": "stripeSyncRevision",
  };
  const values: Record<string, string> = {
    ":subscriptionId": operation.subscriptionId,
  };
  if (expected.stripeSyncRevision === undefined)
    conditions.push("attribute_not_exists(#stripeSyncRevision)");
  else {
    conditions.push("#stripeSyncRevision = :revision");
    values[":revision"] = expected.stripeSyncRevision;
  }
  return transactRenewalRecords([
    { ConditionCheck: renewalRecoveryFence(operation.guildId) },
    {
      ConditionCheck: {
        TableName: table,
        Key: marshall({ guildId: operation.guildId }),
        ConditionExpression: conditions.join(" AND "),
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: marshall(values),
      },
    },
    {
      ConditionCheck: historicalRevisionFence(
        billingChangeControlKey(operation.guildId),
        undefined,
      ),
    },
    {
      Put: {
        TableName: table,
        Item: marshall({
          ...operation,
          guildId: renewalOperationKey(
            operation.guildId,
            operation.operationId,
          ),
        }),
        ConditionExpression: "attribute_not_exists(guildId)",
      },
    },
    {
      Put: {
        TableName: table,
        Item: marshall({
          guildId: renewalControlKey(operation.guildId),
          operationId: operation.operationId,
          revision: operation.revision,
        }),
        ConditionExpression: "attribute_not_exists(guildId)",
      },
    },
  ]);
}

export async function writeRenewalOperation(
  next: RenewalOperation,
  expectedRevision: string,
): Promise<boolean> {
  const table = tableName("GuildSubscriptionTable");
  const control = {
    TableName: table,
    Key: marshall({ guildId: renewalControlKey(next.guildId) }),
    ConditionExpression: "operationId = :operationId",
    ExpressionAttributeValues: marshall({ ":operationId": next.operationId }),
  };
  return transactRenewalRecords([
    {
      Put: {
        TableName: table,
        Item: marshall({
          ...next,
          guildId: renewalOperationKey(next.guildId, next.operationId),
        }),
        ConditionExpression: "#revision = :revision",
        ExpressionAttributeNames: { "#revision": "revision" },
        ExpressionAttributeValues: marshall({ ":revision": expectedRevision }),
      },
    },
    isRenewalComplete(next) ? { Delete: control } : { ConditionCheck: control },
  ]);
}

export async function claimBillingChangeOperation(
  input: BillingChangeClaim,
): Promise<boolean> {
  const operation = input.operation;
  const usage = input.usage && parseChangeUsage(operation, input.usage);
  return transactRenewalRecords([
    { ConditionCheck: renewalRecoveryFence(operation.guildId) },
    {
      ConditionCheck: subscriptionRevisionFence(
        operation.guildId,
        input.expectedSubscription,
      ),
    },
    {
      ConditionCheck: historicalRevisionFence(
        renewalControlKey(operation.guildId),
        undefined,
      ),
    },
    {
      ConditionCheck: {
        TableName: tableName("GuildSubscriptionTable"),
        Key: marshall({ guildId: purchaseRecordKey(operation.guildId) }),
        ConditionExpression:
          "attribute_not_exists(#guildId) OR #state IN (:completed, :expired)",
        ExpressionAttributeNames: { "#guildId": "guildId", "#state": "state" },
        ExpressionAttributeValues: marshall({
          ":completed": "completed",
          ":expired": "expired",
        }),
      },
    },
    {
      Put: {
        TableName: tableName("GuildSubscriptionTable"),
        Item: marshall({
          ...operation,
          guildId: billingChangeOperationKey(
            operation.guildId,
            operation.operationId,
          ),
        }),
        ConditionExpression: "attribute_not_exists(guildId)",
      },
    },
    {
      Put: {
        TableName: tableName("GuildSubscriptionTable"),
        Item: marshall({
          guildId: billingChangeControlKey(operation.guildId),
          operationId: operation.operationId,
        }),
        ConditionExpression: "attribute_not_exists(guildId)",
      },
    },
    ...(usage
      ? [
          { Put: offerUsagePut(usage.next, usage.expected) },
          ...offerAuthorityFences(usage.authority),
        ]
      : []),
  ]);
}

export async function writeBillingChangeOperation(
  input: BillingChangeWrite,
): Promise<boolean> {
  const next = input.next;
  const usage = input.usage && parseChangeUsage(next, input.usage);
  const control = {
    TableName: tableName("GuildSubscriptionTable"),
    Key: marshall({ guildId: billingChangeControlKey(next.guildId) }),
    ConditionExpression: "operationId = :operationId",
    ExpressionAttributeValues: marshall({ ":operationId": next.operationId }),
  };
  return transactRenewalRecords([
    {
      Put: {
        TableName: tableName("GuildSubscriptionTable"),
        Item: marshall({
          ...next,
          guildId: billingChangeOperationKey(next.guildId, next.operationId),
        }),
        ConditionExpression: "#revision = :revision",
        ExpressionAttributeNames: { "#revision": "revision" },
        ExpressionAttributeValues: marshall({
          ":revision": input.expectedRevision,
        }),
      },
    },
    isBillingChangeComplete(next)
      ? { Delete: control }
      : { ConditionCheck: control },
    ...(usage ? [{ Put: offerUsagePut(usage.next, usage.expected) }] : []),
  ]);
}

export async function writeRenewalRecoveryRecord(input: {
  next: RenewalRecovery;
  expectedRevision?: string;
  expectedPointer?: RenewalRecoveryPointer;
  supersededWatch?: Extract<RenewalRecovery, { state: "watching" }>;
  expectedSubscription: GuildSubscription;
  blocking: boolean;
}): Promise<boolean> {
  const next = input.next;
  if (input.expectedSubscription.stripeSubscriptionId !== next.subscriptionId)
    return false;
  const table = tableName("GuildSubscriptionTable");
  const superseded = input.supersededWatch;
  const archived: NonNullable<Parameters<typeof transactRenewalRecords>[0]> =
    superseded
      ? [
          {
            Update: {
              TableName: table,
              Key: marshall({ guildId: renewalRecoveryKey(superseded) }),
              UpdateExpression:
                "SET #state = :ended, #revision = :newRevision REMOVE nextCheckAt, recoveryQueue, recoveryDueAt",
              ConditionExpression:
                "#revision = :revision AND #state = :watching AND enforcementAccepted = :no",
              ExpressionAttributeNames: {
                "#state": "state",
                "#revision": "revision",
              },
              ExpressionAttributeValues: marshall({
                ":ended": "ended",
                ":newRevision": randomUUID(),
                ":revision": superseded.revision,
                ":watching": "watching",
                ":no": false,
              }),
            },
          },
        ]
      : [];
  return transactRenewalRecords([
    ...archived,
    {
      ConditionCheck: subscriptionRevisionFence(
        next.guildId,
        input.expectedSubscription,
      ),
    },
    {
      Put: {
        TableName: table,
        Item: marshall(
          {
            ...next,
            ownerGuildId: next.guildId,
            guildId: renewalRecoveryKey(next),
            ...(renewalRecoveryNextCheck(next) !== undefined
              ? {
                  recoveryQueue: next.mode,
                  recoveryDueAt: renewalRecoveryNextCheck(next),
                }
              : {}),
          },
          { removeUndefinedValues: true },
        ),
        ConditionExpression: input.expectedRevision
          ? "#revision = :revision"
          : "attribute_not_exists(guildId)",
        ...(input.expectedRevision
          ? {
              ExpressionAttributeNames: { "#revision": "revision" },
              ExpressionAttributeValues: marshall({
                ":revision": input.expectedRevision,
              }),
            }
          : {}),
      },
    },
    {
      Put: {
        TableName: table,
        Item: marshall({
          guildId: renewalRecoveryCurrentKey(next.guildId),
          key: renewalRecoveryKey(next),
          revision: next.revision,
          blocking: input.blocking,
        }),
        ConditionExpression: input.expectedPointer
          ? "#revision = :revision"
          : "attribute_not_exists(guildId)",
        ...(input.expectedPointer
          ? {
              ExpressionAttributeNames: { "#revision": "revision" },
              ExpressionAttributeValues: marshall({
                ":revision": input.expectedPointer.revision,
              }),
            }
          : {}),
      },
    },
  ]);
}

export async function listDueRenewalRecoveries(input: {
  mode: "test" | "live";
  now: number;
  limit: number;
  cursor?: string;
}): Promise<{ keys: string[]; cursor?: string }> {
  const cursor = readRenewalRecoveryCursor(input.cursor);
  if (cursor && cursor.recoveryQueue !== input.mode)
    throw new Error("Renewal cursor mode mismatch");
  const response = await dynamoDbClient.send(
    new QueryCommand({
      TableName: tableName("GuildSubscriptionTable"),
      IndexName: RENEWAL_RECOVERY_DUE_INDEX,
      KeyConditionExpression: "recoveryQueue = :mode AND recoveryDueAt <= :now",
      ExpressionAttributeValues: marshall({
        ":mode": input.mode,
        ":now": input.now,
      }),
      Limit: input.limit,
      ...(cursor ? { ExclusiveStartKey: marshall(cursor) } : {}),
    }),
  );
  return {
    keys: (response.Items ?? []).map((item) =>
      z.string().parse(unmarshall(item).guildId),
    ),
    ...(response.LastEvaluatedKey
      ? {
          cursor: writeRenewalRecoveryCursor(
            renewalRecoveryCursorSchema.parse(
              unmarshall(response.LastEvaluatedKey),
            ),
          ),
        }
      : {}),
  };
}
