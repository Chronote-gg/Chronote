import {
  DeleteItemCommand,
  GetItemCommand,
  PutItemCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { createStripeWebhookDynamoRepository } from "./stripeWebhookDynamoRepository";
import type { PaymentTransaction, StripeWebhookEvent } from "../types/db";
import type { RuntimeIdentity } from "../types/deploymentControl";
import { dynamoDbClient, tableName } from "./dynamoClient";
import { isConditionalCheckFailed } from "./dynamoConditionFailure";

// Write to PaymentTransaction Table
export async function writePaymentTransaction(
  transaction: PaymentTransaction,
): Promise<void> {
  const params = {
    TableName: tableName("PaymentTransactionTable"),
    Item: marshall(
      { ...transaction, TransactionID: transaction.transactionID },
      { removeUndefinedValues: true },
    ),
  };
  const command = new PutItemCommand(params);
  await dynamoDbClient.send(command);
}

// Read from PaymentTransaction Table
export async function getPaymentTransaction(
  transactionID: string,
): Promise<PaymentTransaction | undefined> {
  const params = {
    TableName: tableName("PaymentTransactionTable"),
    Key: marshall({ TransactionID: transactionID }),
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Item) {
    return unmarshall(result.Item) as PaymentTransaction;
  }
  return undefined;
}

// Stripe Webhook Event Table (idempotency)
export async function tryCreateStripeWebhookEvent(
  event: StripeWebhookEvent,
): Promise<boolean> {
  const params = {
    TableName: tableName("StripeWebhookEventTable"),
    Item: marshall(event, { removeUndefinedValues: true }),
    ConditionExpression: "attribute_not_exists(eventId)",
  };
  const command = new PutItemCommand(params);
  try {
    await dynamoDbClient.send(command);
    return true;
  } catch (error) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

export async function deleteStripeWebhookEvent(eventId: string): Promise<void> {
  const params = {
    TableName: tableName("StripeWebhookEventTable"),
    Key: marshall({ eventId }),
  };
  const command = new DeleteItemCommand(params);
  await dynamoDbClient.send(command);
}

export async function getStripeWebhookEvent(
  eventId: string,
): Promise<StripeWebhookEvent | undefined> {
  const params = {
    TableName: tableName("StripeWebhookEventTable"),
    Key: marshall({ eventId }),
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Item) {
    return unmarshall(result.Item) as StripeWebhookEvent;
  }
  return undefined;
}

function stripeWebhookDynamoRepository() {
  return createStripeWebhookDynamoRepository(
    dynamoDbClient,
    tableName("StripeWebhookEventTable"),
  );
}

export const claimStripeWebhookEvent = (event: StripeWebhookEvent) =>
  stripeWebhookDynamoRepository().claim(event);
export const finishStripeWebhookEvent = (
  eventId: string,
  token: string,
  release: boolean,
) => stripeWebhookDynamoRepository().finish(eventId, token, release);
export const admitStripeWebhookEvent = (
  eventId: string,
  token: string,
  attemptId: string,
  runtime: RuntimeIdentity,
) => stripeWebhookDynamoRepository().admit(eventId, token, attemptId, runtime);
export const failStripeWebhookEvent = (eventId: string, token: string) =>
  stripeWebhookDynamoRepository().fail(eventId, token);
