import {
  DeleteItemCommand,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { DictionaryEntry } from "../types/db";
import { dynamoDbClient, tableName } from "./dynamoClient";
import { isConditionalCheckFailed } from "./dynamoConditionFailure";

// Dictionary operations
const dictionaryRevisionSid = (guildId: string) =>
  `dictionaryRevision#${guildId}`;
const DICTIONARY_LOCK_TTL_SECONDS = 30;
const DICTIONARY_COMMIT_TTL_SECONDS = 300;
const DICTIONARY_LOCK_ATTEMPTS = 10;
const DICTIONARY_LOCK_RETRY_MS = 25;
const DICTIONARY_REVISION_RECONCILE_ATTEMPTS = 3;
const DICTIONARY_AMBIGUOUS_READ_ATTEMPTS = 3;

export async function acquireDictionaryLock(
  guildId: string,
): Promise<string | undefined> {
  const token = randomUUID();
  for (let attempt = 0; attempt < DICTIONARY_LOCK_ATTEMPTS; attempt += 1) {
    const now = Math.floor(Date.now() / 1000);
    const command = new UpdateItemCommand({
      TableName: tableName("SessionTable"),
      Key: marshall({ sid: dictionaryRevisionSid(guildId) }),
      UpdateExpression:
        "SET #lockToken = :lockToken, #lockExpiresAt = :lockExpiresAt",
      ConditionExpression:
        "attribute_not_exists(#lockToken) OR attribute_not_exists(#lockExpiresAt) OR #lockExpiresAt < :now",
      ExpressionAttributeNames: {
        "#lockToken": "lockToken",
        "#lockExpiresAt": "lockExpiresAt",
      },
      ExpressionAttributeValues: marshall({
        ":lockToken": token,
        ":lockExpiresAt": now + DICTIONARY_LOCK_TTL_SECONDS,
        ":now": now,
      }),
    });
    try {
      await dynamoDbClient.send(command);
      return token;
    } catch (error) {
      if (!isConditionalCheckFailed(error)) throw error;
      if (attempt + 1 < DICTIONARY_LOCK_ATTEMPTS) {
        await new Promise((resolve) =>
          setTimeout(resolve, DICTIONARY_LOCK_RETRY_MS),
        );
      }
    }
  }
  return undefined;
}

export async function releaseDictionaryLock(
  guildId: string,
  token: string,
): Promise<void> {
  const command = new UpdateItemCommand({
    TableName: tableName("SessionTable"),
    Key: marshall({ sid: dictionaryRevisionSid(guildId) }),
    UpdateExpression: "REMOVE #lockToken, #lockExpiresAt",
    ConditionExpression: "#lockToken = :lockToken",
    ExpressionAttributeNames: {
      "#lockToken": "lockToken",
      "#lockExpiresAt": "lockExpiresAt",
    },
    ExpressionAttributeValues: marshall({ ":lockToken": token }),
  });
  try {
    await dynamoDbClient.send(command);
  } catch (error) {
    if (!isConditionalCheckFailed(error)) {
      console.warn("Failed releasing dictionary lock; lease will expire", {
        guildId,
        error,
      });
    }
  }
}

export async function renewDictionaryLock(
  guildId: string,
  token: string,
  ttlSeconds = DICTIONARY_LOCK_TTL_SECONDS,
): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const command = new UpdateItemCommand({
    TableName: tableName("SessionTable"),
    Key: marshall({ sid: dictionaryRevisionSid(guildId) }),
    UpdateExpression: "SET #lockExpiresAt = :lockExpiresAt",
    ConditionExpression: "#lockToken = :lockToken AND #lockExpiresAt >= :now",
    ExpressionAttributeNames: {
      "#lockToken": "lockToken",
      "#lockExpiresAt": "lockExpiresAt",
    },
    ExpressionAttributeValues: marshall({
      ":lockToken": token,
      ":lockExpiresAt": now + ttlSeconds,
      ":now": now,
    }),
  });
  try {
    await dynamoDbClient.send(command);
    return true;
  } catch (error) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

export async function getDictionaryRevision(guildId: string): Promise<number> {
  const command = new GetItemCommand({
    TableName: tableName("SessionTable"),
    Key: marshall({ sid: dictionaryRevisionSid(guildId) }),
    ConsistentRead: true,
  });
  const result = await dynamoDbClient.send(command);
  if (!result.Item) return 0;
  const revision = unmarshall(result.Item).revision;
  return typeof revision === "number" ? revision : 0;
}

async function advanceDictionaryRevision(
  guildId: string,
  lockToken: string,
  currentRevision: number,
): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const command = new UpdateItemCommand({
    TableName: tableName("SessionTable"),
    Key: marshall({ sid: dictionaryRevisionSid(guildId) }),
    UpdateExpression: "SET #revision = :nextRevision",
    ConditionExpression:
      "#lockToken = :lockToken AND #lockExpiresAt >= :now AND (attribute_not_exists(#revision) OR #revision = :currentRevision)",
    ExpressionAttributeNames: {
      "#lockToken": "lockToken",
      "#lockExpiresAt": "lockExpiresAt",
      "#revision": "revision",
    },
    ExpressionAttributeValues: marshall({
      ":lockToken": lockToken,
      ":now": now,
      ":currentRevision": currentRevision,
      ":nextRevision": currentRevision + 1,
    }),
  });
  try {
    await dynamoDbClient.send(command);
    return true;
  } catch (error) {
    if (!isConditionalCheckFailed(error)) throw error;
    return (await getDictionaryRevision(guildId)) === currentRevision + 1;
  }
}

async function reconcileDictionaryRevision(
  guildId: string,
  lockToken: string,
  currentRevision: number,
): Promise<boolean> {
  let lastError: unknown;
  for (
    let attempt = 0;
    attempt < DICTIONARY_REVISION_RECONCILE_ATTEMPTS;
    attempt += 1
  ) {
    try {
      if (
        await advanceDictionaryRevision(guildId, lockToken, currentRevision)
      ) {
        return true;
      }
    } catch (error) {
      lastError = error;
    }
    try {
      const observedRevision = await getDictionaryRevision(guildId);
      if (observedRevision === currentRevision + 1) return true;
      if (observedRevision !== currentRevision) return false;
      if (
        !(await renewDictionaryLock(
          guildId,
          lockToken,
          DICTIONARY_COMMIT_TTL_SECONDS,
        ))
      ) {
        return false;
      }
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError) throw lastError;
  return false;
}

type DictionaryEntryReadback =
  { verified: true; entry?: DictionaryEntry } | { verified: false };
type DictionaryDeleteOutcome =
  { verified: true } | { verified: false; error: unknown };

async function readDictionaryEntryAfterAmbiguousMutation(
  guildId: string,
  termKey: string,
): Promise<DictionaryEntryReadback> {
  for (
    let attempt = 0;
    attempt < DICTIONARY_AMBIGUOUS_READ_ATTEMPTS;
    attempt += 1
  ) {
    try {
      return {
        verified: true,
        entry: await getDictionaryEntry(guildId, termKey),
      };
    } catch {
      // Each GetItem call already uses the SDK retry policy. A new call gives a
      // transiently failed read another independent chance while the lock holds.
    }
  }
  return { verified: false };
}

async function dictionaryEntryWasPersisted(
  entry: DictionaryEntry,
): Promise<boolean | undefined> {
  const readback = await readDictionaryEntryAfterAmbiguousMutation(
    entry.guildId,
    entry.termKey,
  );
  if (!readback.verified) return undefined;
  const normalizedEntry = unmarshall(
    marshall(entry, { removeUndefinedValues: true }),
  ) as DictionaryEntry;
  return isDeepStrictEqual(readback.entry, normalizedEntry);
}

async function deleteDictionaryEntryRecord(
  guildId: string,
  termKey: string,
): Promise<DictionaryDeleteOutcome> {
  try {
    await dynamoDbClient.send(
      new DeleteItemCommand({
        TableName: tableName("DictionaryTable"),
        Key: marshall({ guildId, termKey }),
      }),
    );
    return { verified: true };
  } catch (error) {
    const readback = await readDictionaryEntryAfterAmbiguousMutation(
      guildId,
      termKey,
    );
    if (!readback.verified) return { verified: false, error };
    if (readback.entry) throw error;
    return { verified: true };
  }
}

function dictionaryEntryCondition(
  expectedUpdatedAt: string | null | undefined,
): Pick<
  PutItemCommand["input"],
  | "ConditionExpression"
  | "ExpressionAttributeNames"
  | "ExpressionAttributeValues"
> {
  if (expectedUpdatedAt === undefined) return {};
  if (expectedUpdatedAt === null) {
    return {
      ConditionExpression: "attribute_not_exists(#termKey)",
      ExpressionAttributeNames: { "#termKey": "termKey" },
    };
  }
  return {
    ConditionExpression: "#updatedAt = :expectedUpdatedAt",
    ExpressionAttributeNames: { "#updatedAt": "updatedAt" },
    ExpressionAttributeValues: marshall({
      ":expectedUpdatedAt": expectedUpdatedAt,
    }),
  };
}

export async function writeDictionaryEntry(
  entry: DictionaryEntry,
  expectedUpdatedAt?: string | null,
  expectedRevision?: number,
): Promise<boolean> {
  const lockToken = await acquireDictionaryLock(entry.guildId);
  if (!lockToken) return false;
  const entryCondition = dictionaryEntryCondition(expectedUpdatedAt);
  let ambiguousPutError: unknown;
  let putOutcomeUnknown = false;
  try {
    const currentRevision = await getDictionaryRevision(entry.guildId);
    if (
      expectedRevision !== undefined &&
      expectedRevision !== currentRevision
    ) {
      return false;
    }
    if (
      !(await renewDictionaryLock(
        entry.guildId,
        lockToken,
        DICTIONARY_COMMIT_TTL_SECONDS,
      ))
    ) {
      return false;
    }
    try {
      await dynamoDbClient.send(
        new PutItemCommand({
          TableName: tableName("DictionaryTable"),
          Item: marshall(entry, { removeUndefinedValues: true }),
          ...entryCondition,
        }),
      );
    } catch (error) {
      const persisted = await dictionaryEntryWasPersisted(entry);
      if (persisted === false) throw error;
      if (persisted === undefined) {
        ambiguousPutError = error;
        putOutcomeUnknown = true;
      }
    }
    const reconciled = await reconcileDictionaryRevision(
      entry.guildId,
      lockToken,
      currentRevision,
    );
    if (putOutcomeUnknown) throw ambiguousPutError;
    return reconciled;
  } catch (error) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  } finally {
    await releaseDictionaryLock(entry.guildId, lockToken);
  }
}

export async function getDictionaryEntry(
  guildId: string,
  termKey: string,
): Promise<DictionaryEntry | undefined> {
  const params = {
    TableName: tableName("DictionaryTable"),
    Key: marshall({ guildId, termKey }),
    ConsistentRead: true,
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Item) {
    return unmarshall(result.Item) as DictionaryEntry;
  }
  return undefined;
}

export async function listDictionaryEntries(
  guildId: string,
  consistentRead = false,
): Promise<DictionaryEntry[]> {
  const params = {
    TableName: tableName("DictionaryTable"),
    KeyConditionExpression: "guildId = :guildId",
    ExpressionAttributeValues: marshall({
      ":guildId": guildId,
    }),
    ConsistentRead: consistentRead,
  };
  const command = new QueryCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Items) {
    return result.Items.map((item) => unmarshall(item) as DictionaryEntry);
  }
  return [];
}

export async function deleteDictionaryEntry(
  guildId: string,
  termKey: string,
): Promise<void> {
  const lockToken = await acquireDictionaryLock(guildId);
  if (!lockToken) throw new Error("Dictionary is busy. Try again.");
  try {
    const currentRevision = await getDictionaryRevision(guildId);
    if (
      !(await renewDictionaryLock(
        guildId,
        lockToken,
        DICTIONARY_COMMIT_TTL_SECONDS,
      ))
    ) {
      throw new Error("Dictionary changed while deleting an entry.");
    }
    const deleteOutcome = await deleteDictionaryEntryRecord(guildId, termKey);
    if (
      !(await reconcileDictionaryRevision(guildId, lockToken, currentRevision))
    ) {
      throw new Error("Dictionary changed while deleting an entry.");
    }
    if (!deleteOutcome.verified) throw deleteOutcome.error;
  } finally {
    await releaseDictionaryLock(guildId, lockToken);
  }
}

export async function clearDictionaryEntries(guildId: string): Promise<void> {
  const lockToken = await acquireDictionaryLock(guildId);
  if (!lockToken) throw new Error("Dictionary is busy. Try again.");
  let deletedAny = false;
  try {
    const currentRevision = await getDictionaryRevision(guildId);
    if (
      !(await renewDictionaryLock(
        guildId,
        lockToken,
        DICTIONARY_COMMIT_TTL_SECONDS,
      ))
    ) {
      throw new Error("Dictionary changed while clearing entries.");
    }
    const entries = await listDictionaryEntries(guildId, true);
    let deleteError: unknown;
    try {
      for (const entry of entries) {
        const deleteOutcome = await deleteDictionaryEntryRecord(
          guildId,
          entry.termKey,
        );
        deletedAny = true;
        if (!deleteOutcome.verified) {
          deleteError = deleteOutcome.error;
          break;
        }
      }
    } catch (error) {
      deleteError = error;
    }
    if (
      deletedAny &&
      !(await reconcileDictionaryRevision(guildId, lockToken, currentRevision))
    ) {
      throw new Error("Dictionary changed while clearing entries.");
    }
    if (deleteError) throw deleteError;
  } finally {
    await releaseDictionaryLock(guildId, lockToken);
  }
}
