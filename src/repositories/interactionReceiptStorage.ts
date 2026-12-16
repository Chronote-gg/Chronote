import {
  DeleteItemCommand,
  GetItemCommand,
  PutItemCommand,
  TransactWriteItemsCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { getRuntimeInstanceId } from "../services/runtimeInstanceService";
import { classifyDeploymentTransactionError } from "./deploymentControlRepository";
import { config } from "../services/configService";
import type { InteractionReceipt } from "../types/db";
import { dynamoDbClient, tableName } from "./dynamoClient";
import { isConditionalCheckFailed } from "./dynamoConditionFailure";

export async function getInteractionReceipt(
  interactionId: string,
): Promise<InteractionReceipt | undefined> {
  const result = await dynamoDbClient.send(
    new GetItemCommand({
      TableName: tableName("InteractionReceiptTable"),
      Key: marshall({ interactionId }),
    }),
  );
  return result.Item
    ? (unmarshall(result.Item) as InteractionReceipt)
    : undefined;
}

const runtimeInteractionReceipts = new Map<string, InteractionReceipt>();
/** DynamoDB caps a ClientRequestToken at 36 characters. */
const CLIENT_REQUEST_TOKEN_LENGTH = 36;
/**
 * One token per interaction, worker and attempt: the SDK's internal retries
 * of an attempt replay it, while a new attempt after a cancellation is a new
 * request rather than a possible replay of that cancellation.
 */
const receiptRequestToken = (interactionId: string, attempt: number) =>
  createHash("sha256")
    .update(`${interactionId}\n${getRuntimeInstanceId()}\n${attempt}`)
    .digest("hex")
    .slice(0, CLIENT_REQUEST_TOKEN_LENGTH);

/** Two concurrent claims of one key cancel each other; a retry settles which one holds it. */
const RECEIPT_CLAIM_ATTEMPTS = 3;
const RECEIPT_CONFLICT_RETRY_MS = 20;
const RECEIPT_CONFLICT_JITTER_MS = 30;

/**
 * Insert-only claims are a one-item transaction so the SDK's retry after a
 * lost response replays as success instead of reading as someone else's
 * claim. A conflict is retried as a new attempt, which lands as ours or
 * fails the condition as theirs.
 */
async function claimInsertOnlyReceipt(
  receipt: InteractionReceipt,
  signal?: AbortSignal,
): Promise<boolean> {
  // Tokens are derived before the first await, while this call's identity is current.
  const commands = Array.from(
    { length: RECEIPT_CLAIM_ATTEMPTS },
    (_, index) =>
      new TransactWriteItemsCommand({
        ClientRequestToken: receiptRequestToken(
          receipt.interactionId,
          index + 1,
        ),
        TransactItems: [
          {
            Put: {
              TableName: tableName("InteractionReceiptTable"),
              Item: marshall(receipt, { removeUndefinedValues: true }),
              ConditionExpression: "attribute_not_exists(interactionId)",
            },
          },
        ],
      }),
  );
  for (const [index, command] of commands.entries()) {
    const attempt = index + 1;
    try {
      await dynamoDbClient.send(
        command,
        signal ? { abortSignal: signal } : undefined,
      );
      return true;
    } catch (error) {
      const outcome = classifyDeploymentTransactionError(error);
      if (outcome === "stale") return false;
      if (outcome !== "conflict") throw error;
    }
    if (attempt < RECEIPT_CLAIM_ATTEMPTS)
      await sleep(
        RECEIPT_CONFLICT_RETRY_MS + Math.random() * RECEIPT_CONFLICT_JITTER_MS,
        undefined,
        { signal },
      );
  }
  // Still contested: this worker cannot show it holds the receipt, so it must not answer.
  return false;
}

export async function tryCreateInteractionReceipt(
  receipt: InteractionReceipt,
  replaceExpiredBefore?: number,
  signal?: AbortSignal,
): Promise<boolean> {
  // Opt-in cooldown receipts are read and released through DynamoDB, so only
  // insert-only interaction claims use the in-process store in mock mode.
  if (config.mock.enabled && replaceExpiredBefore === undefined) {
    if (runtimeInteractionReceipts.has(receipt.interactionId)) return false;
    runtimeInteractionReceipts.set(receipt.interactionId, receipt);
    return true;
  }
  if (replaceExpiredBefore === undefined)
    return claimInsertOnlyReceipt(receipt, signal);
  try {
    await dynamoDbClient.send(
      new PutItemCommand({
        TableName: tableName("InteractionReceiptTable"),
        Item: marshall(receipt, { removeUndefinedValues: true }),
        ConditionExpression:
          "attribute_not_exists(interactionId) OR expiresAt <= :now",
        ExpressionAttributeValues: marshall({
          ":now": replaceExpiredBefore,
        }),
      }),
    );
    return true;
  } catch (error) {
    if (classifyDeploymentTransactionError(error) === "stale") {
      return false;
    }
    throw error;
  }
}

export async function releaseInteractionReceipt(
  receipt: InteractionReceipt,
): Promise<boolean> {
  try {
    await dynamoDbClient.send(
      new DeleteItemCommand({
        TableName: tableName("InteractionReceiptTable"),
        Key: marshall({ interactionId: receipt.interactionId }),
        ConditionExpression:
          "createdAt = :createdAt AND expiresAt = :expiresAt",
        ExpressionAttributeValues: marshall({
          ":createdAt": receipt.createdAt,
          ":expiresAt": receipt.expiresAt,
        }),
      }),
    );
    return true;
  } catch (error) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}
