import {
  GetItemCommand,
  TransactWriteItemsCommand,
  type ConditionCheck,
  type Put,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { z } from "zod";
import {
  historicalOfferImportKey,
  historicalOfferImportSchema,
  parseHistoricalOfferImportWrite,
  type HistoricalOfferImport,
  type HistoricalOfferImportWrite,
} from "../types/historicalOfferImport";
import {
  HISTORY_WRITER_VERSION,
  historyWriterBoundaryKey,
  historyWriterBoundarySchema,
  validateBoundarySample,
  type HistoryWriterBoundary,
} from "../types/historyWriterBoundary";
import {
  offerUsageKey,
  offerUsageSchema,
  parseOfferUsageChange,
  type IntroOfferId,
  type OfferUsage,
  type OfferUsageWrite,
  type ProviderMode,
} from "../types/offerUsage";
import type { PurchaseAttempt } from "../types/purchase";
import { dynamoDbClient, tableName } from "./dynamoClient";
import {
  purchaseRecordKey,
  subscriptionRevisionFence,
  historicalRevisionFence,
  offerUsagePut,
  offerAuthorityFences,
} from "./billingTransactionItems";

function readOfferRecord(key: string) {
  return dynamoDbClient.send(
    new GetItemCommand({
      TableName: tableName("GuildSubscriptionTable"),
      Key: marshall({ guildId: key }),
      ConsistentRead: true,
    }),
  );
}

export async function readOfferUsage(
  guildId: string,
  offerId: IntroOfferId,
  mode: ProviderMode,
): Promise<OfferUsage | undefined> {
  const key = offerUsageKey(guildId, offerId, mode);
  const result = await readOfferRecord(key);
  if (!result.Item) return undefined;
  const { guildId: storedKey, serverId, ...record } = unmarshall(result.Item);
  if (
    storedKey !== key ||
    serverId !== guildId ||
    record.offerId !== offerId ||
    record.mode !== mode
  )
    throw new Error("Stored offer usage scope mismatch");
  return offerUsageSchema.parse({ ...record, guildId });
}

export async function compareAndWriteOfferUsage(
  input: OfferUsageWrite,
): Promise<boolean> {
  const { next, expected, authority } = parseOfferUsageChange(input);
  try {
    await dynamoDbClient.send(
      new TransactWriteItemsCommand({
        TransactItems: [
          {
            ConditionCheck: subscriptionRevisionFence(
              next.guildId,
              input.pointer,
            ),
          },
          {
            ConditionCheck: {
              TableName: tableName("GuildSubscriptionTable"),
              Key: marshall({ guildId: purchaseRecordKey(next.guildId) }),
              ConditionExpression:
                "#revision = :revision AND #attemptId = :attemptId AND #mode = :mode",
              ExpressionAttributeNames: {
                "#revision": "revision",
                "#attemptId": "attemptId",
                "#mode": "mode",
              },
              ExpressionAttributeValues: marshall({
                ":revision": input.operation.revision,
                ":attemptId": input.operation.attemptId,
                ":mode": next.mode,
              }),
            },
          },
          { Put: offerUsagePut(next, expected) },
          ...offerAuthorityFences(authority),
        ],
      }),
    );
    return true;
  } catch (error) {
    if (isBillingTransactionConflict(error)) return false;
    throw error;
  }
}

function isBillingTransactionConflict(error: unknown): boolean {
  const failure = billingCancellationSchema.safeParse(error);
  if (!failure.success) return false;
  const codes = failure.data.CancellationReasons.map((reason) => reason.Code);
  return (
    codes.some(
      (code) =>
        code === "ConditionalCheckFailed" || code === "TransactionConflict",
    ) &&
    codes.every(
      (code) =>
        !code ||
        ["None", "ConditionalCheckFailed", "TransactionConflict"].includes(
          code,
        ),
    )
  );
}

const billingCancellationSchema = z.object({
  name: z.literal("TransactionCanceledException"),
  CancellationReasons: z.array(z.object({ Code: z.string().optional() })),
});

export async function readHistoricalOfferImport(
  guildId: string,
  offerId: IntroOfferId,
  mode: ProviderMode,
  accountId: string,
): Promise<HistoricalOfferImport | undefined> {
  const key = historicalOfferImportKey(guildId, offerId, mode, accountId);
  const result = await readOfferRecord(key);
  if (!result.Item) return undefined;
  const { guildId: storedKey, serverId, ...record } = unmarshall(result.Item);
  if (
    storedKey !== key ||
    serverId !== guildId ||
    record.accountId !== accountId ||
    record.mode !== mode ||
    record.offerId !== offerId
  )
    throw new Error("Stored historical import scope mismatch");
  return historicalOfferImportSchema.parse({ ...record, guildId });
}

export async function compareAndWriteHistoricalOfferImport(
  input: HistoricalOfferImportWrite,
): Promise<boolean> {
  const { next, expected, usageNext, usageExpected } =
    parseHistoricalOfferImportWrite(input);
  const key = historicalOfferImportKey(
    next.guildId,
    next.offerId,
    next.mode,
    next.accountId,
  );
  try {
    await dynamoDbClient.send(
      new TransactWriteItemsCommand({
        TransactItems: [
          {
            ConditionCheck: subscriptionRevisionFence(
              next.guildId,
              input.pointer,
            ),
          },
          {
            ConditionCheck: historicalOperationFence(
              next.guildId,
              input.operation,
            ),
          },
          usageNext
            ? { Put: offerUsagePut(usageNext, usageExpected) }
            : {
                ConditionCheck: historicalRevisionFence(
                  offerUsageKey(next.guildId, next.offerId, next.mode),
                  usageExpected?.revision,
                ),
              },
          {
            Put: {
              ...historicalImportPut(key, next, expected?.revision),
            },
          },
          ...(next.state === "unused"
            ? [{ ConditionCheck: historyWriterBoundaryFence(next) }]
            : []),
        ],
      }),
    );
    return true;
  } catch (error) {
    if (isBillingTransactionConflict(error)) return false;
    throw error;
  }
}

function historicalOperationFence(
  guildId: string,
  operation: PurchaseAttempt | undefined,
): ConditionCheck {
  if (!operation)
    return historicalRevisionFence(purchaseRecordKey(guildId), undefined);
  return {
    TableName: tableName("GuildSubscriptionTable"),
    Key: marshall({ guildId: purchaseRecordKey(guildId) }),
    ConditionExpression:
      "#revision = :revision AND #attemptId = :attemptId AND #mode = :mode",
    ExpressionAttributeNames: {
      "#revision": "revision",
      "#attemptId": "attemptId",
      "#mode": "mode",
    },
    ExpressionAttributeValues: marshall({
      ":revision": operation.revision,
      ":attemptId": operation.attemptId,
      ":mode": operation.mode,
    }),
  };
}

function historicalImportPut(
  key: string,
  next: HistoricalOfferImport,
  revision: string | undefined,
): Put {
  const fence = historicalRevisionFence(key, revision);
  return {
    TableName: fence.TableName,
    Item: marshall({ ...next, guildId: key, serverId: next.guildId }),
    ConditionExpression: fence.ConditionExpression,
    ExpressionAttributeNames: fence.ExpressionAttributeNames,
    ...(fence.ExpressionAttributeValues
      ? { ExpressionAttributeValues: fence.ExpressionAttributeValues }
      : {}),
  };
}

function historyWriterBoundaryFence(
  next: Extract<HistoricalOfferImport, { state: "unused" }>,
): ConditionCheck {
  return {
    TableName: tableName("GuildSubscriptionTable"),
    Key: marshall({
      guildId: historyWriterBoundaryKey(next.accountId, next.mode),
    }),
    ConditionExpression:
      "#revision = :revision AND #state = :state AND #version = :version AND #cutover <= :cutoff AND #verified <= :verified",
    ExpressionAttributeNames: {
      "#revision": "revision",
      "#state": "state",
      "#version": "writerVersion",
      "#cutover": "cutoverAt",
      "#verified": "verifiedAt",
    },
    ExpressionAttributeValues: marshall({
      ":revision": next.writerBoundaryRevision,
      ":state": "verified",
      ":version": HISTORY_WRITER_VERSION,
      ":cutoff": next.createdBefore * 1000,
      ":verified": next.verifiedAt,
    }),
  };
}

export async function readHistoryWriterBoundary(
  accountId: string,
  mode: ProviderMode,
): Promise<HistoryWriterBoundary | undefined> {
  const key = historyWriterBoundaryKey(accountId, mode);
  const result = await readOfferRecord(key);
  if (!result.Item) return undefined;
  const { guildId: storedKey, ...record } = unmarshall(result.Item);
  if (
    storedKey !== key ||
    record.accountId !== accountId ||
    record.mode !== mode
  )
    throw new Error("Stored writer boundary scope mismatch");
  return historyWriterBoundarySchema.parse(record);
}

export async function compareAndWriteHistoryWriterBoundary(
  next: HistoryWriterBoundary,
  expected: HistoryWriterBoundary | undefined,
  sample: PurchaseAttempt,
): Promise<boolean> {
  validateBoundarySample(next, expected, sample);
  const key = historyWriterBoundaryKey(next.accountId, next.mode);
  const fence = historicalRevisionFence(key, expected?.revision);
  try {
    await dynamoDbClient.send(
      new TransactWriteItemsCommand({
        TransactItems: [
          { ConditionCheck: historicalOperationFence(sample.guildId, sample) },
          {
            Put: {
              TableName: fence.TableName,
              Item: marshall({ ...next, guildId: key }),
              ConditionExpression: fence.ConditionExpression,
              ExpressionAttributeNames: fence.ExpressionAttributeNames,
              ...(fence.ExpressionAttributeValues
                ? { ExpressionAttributeValues: fence.ExpressionAttributeValues }
                : {}),
            },
          },
        ],
      }),
    );
    return true;
  } catch (error) {
    if (isBillingTransactionConflict(error)) return false;
    throw error;
  }
}

export async function removeHistoryWriterBoundary(
  expected: HistoryWriterBoundary,
): Promise<boolean> {
  historyWriterBoundarySchema.parse(expected);
  const fence = historicalRevisionFence(
    historyWriterBoundaryKey(expected.accountId, expected.mode),
    expected.revision,
  );
  try {
    await dynamoDbClient.send(
      new TransactWriteItemsCommand({ TransactItems: [{ Delete: fence }] }),
    );
    return true;
  } catch (error) {
    if (isBillingTransactionConflict(error)) return false;
    throw error;
  }
}
