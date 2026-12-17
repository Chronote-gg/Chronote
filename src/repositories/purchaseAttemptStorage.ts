import {
  GetItemCommand,
  TransactWriteItemsCommand,
  type TransactionCanceledException,
  type Put,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { billingChangeControlKey } from "../types/billingChange";
import type { GuildSubscription } from "../types/db";
import {
  parseOfferUsageChange,
  type OfferUsageMutation,
} from "../types/offerUsage";
import {
  type PurchaseAttempt,
  type PurchaseIncident,
  assertPurchaseInvoiceBinding,
} from "../types/purchase";
import { dynamoDbClient, tableName } from "./dynamoClient";
import {
  purchaseRecordKey,
  billingPutCondition,
  subscriptionRevisionFields,
  historicalRevisionFence,
  renewalRecoveryFence,
  offerUsagePut,
  offerAuthorityFences,
} from "./billingTransactionItems";

export async function readPurchaseAttempt(
  guildId: string,
): Promise<PurchaseAttempt | undefined> {
  const result = await dynamoDbClient.send(
    new GetItemCommand({
      TableName: tableName("GuildSubscriptionTable"),
      Key: marshall({ guildId: purchaseRecordKey(guildId) }),
      ConsistentRead: true,
    }),
  );
  if (!result.Item) return undefined;
  const record = unmarshall(result.Item);
  return { ...record, guildId } as PurchaseAttempt;
}

function purchaseAttemptPut(
  next: PurchaseAttempt,
  expected: PurchaseAttempt | undefined,
): Put {
  return {
    TableName: tableName("GuildSubscriptionTable"),
    Item: marshall(
      { ...next, guildId: purchaseRecordKey(next.guildId) },
      { removeUndefinedValues: true },
    ),
    ...billingPutCondition(expected),
  };
}

function isPurchaseTransactionConflict(error: unknown): boolean {
  const cancellation = error as TransactionCanceledException;
  return Boolean(
    cancellation.name === "TransactionCanceledException" &&
    cancellation.CancellationReasons?.some(
      (reason) =>
        reason.Code === "ConditionalCheckFailed" ||
        reason.Code === "TransactionConflict",
    ) &&
    cancellation.CancellationReasons.every(
      (reason) =>
        !reason.Code ||
        ["None", "ConditionalCheckFailed", "TransactionConflict"].includes(
          reason.Code,
        ),
    ),
  );
}

export async function compareAndWritePurchaseAttempt(
  next: PurchaseAttempt,
  expected: PurchaseAttempt | undefined,
  pointer: GuildSubscription | undefined,
  incident?: PurchaseIncident,
  offerUsage?: OfferUsageMutation,
): Promise<boolean> {
  assertPurchaseInvoiceBinding(next, expected);
  const usage =
    offerUsage &&
    parseOfferUsageChange({ ...offerUsage, pointer, operation: next });

  const { conditions, names, values } = subscriptionRevisionFields(pointer);

  try {
    await dynamoDbClient.send(
      new TransactWriteItemsCommand({
        TransactItems: [
          {
            ConditionCheck: {
              TableName: tableName("GuildSubscriptionTable"),
              Key: marshall({ guildId: next.guildId }),
              ConditionExpression: conditions.join(" AND "),
              ExpressionAttributeNames: names,
              ...(Object.keys(values).length
                ? { ExpressionAttributeValues: marshall(values) }
                : {}),
            },
          },
          { Put: purchaseAttemptPut(next, expected) },
          ...(next.state === "preparing" &&
          next.attemptId !== expected?.attemptId
            ? [
                {
                  ConditionCheck: historicalRevisionFence(
                    billingChangeControlKey(next.guildId),
                    undefined,
                  ),
                },
                {
                  ConditionCheck: renewalRecoveryFence(next.guildId),
                },
              ]
            : []),
          ...(usage
            ? [
                { Put: offerUsagePut(usage.next, usage.expected) },
                ...offerAuthorityFences(usage.authority),
              ]
            : []),
          ...(incident
            ? [
                {
                  Update: purchaseIncidentUpdate(incident),
                },
              ]
            : []),
        ],
      }),
    );
    return true;
  } catch (error) {
    if (isPurchaseTransactionConflict(error)) {
      await new Promise((resolve) =>
        setTimeout(resolve, 25 + Math.floor(Math.random() * 50)),
      );
      return false;
    }
    throw error;
  }
}

function purchaseIncidentUpdate(incident: PurchaseIncident) {
  const { guildId: originalGuildId, key, ...fields } = incident;
  const names: Record<string, string> = {};
  const values: Record<string, string> = {};
  const expressions: string[] = [];
  for (const [name, value] of Object.entries({ ...fields, originalGuildId })) {
    if (value === undefined) continue;
    names[`#${name}`] = name;
    values[`:${name}`] = value;
    expressions.push(
      ["firstObservedAt", "incomingAttemptId"].includes(name)
        ? `#${name} = if_not_exists(#${name}, :${name})`
        : `#${name} = :${name}`,
    );
  }
  return {
    TableName: tableName("GuildSubscriptionTable"),
    Key: marshall({ guildId: key }),
    UpdateExpression: `SET ${expressions.join(", ")}`,
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: marshall(values),
  };
}
