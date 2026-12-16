import {
  type DynamoDBClient,
  type TransactWriteItem,
  GetItemCommand,
  PutItemCommand,
  TransactWriteItemsCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { completeConditionalCancellation } from "./deploymentControlErrors";
import { dynamoDbClient, tableName } from "./dynamoClient";
import type { ConfigOverrideRecord } from "../types/db";
import {
  deleteConfigOverride,
  listConfigOverrides,
  scanConfigOverridesByScopePrefix,
  writeConfigOverride,
} from "../db";
import { config } from "../services/configService";
import { getMockStore } from "./mockStore";

type CreateChannelAutoRecordOverrides = {
  serverScopeId: string;
  hasChannelDestination: boolean;
  enabled: ConfigOverrideRecord;
  destination: ConfigOverrideRecord;
};

function serverAutoRecordGuard(
  TableName: string,
  scopeId: string,
  configKey: string,
): TransactWriteItem {
  return {
    ConditionCheck: {
      TableName,
      Key: marshall({ scopeId, configKey }),
      ConditionExpression:
        "attribute_not_exists(scopeId) OR #value = :disabled",
      ExpressionAttributeNames: { "#value": "value" },
      ExpressionAttributeValues: marshall({ ":disabled": false }),
    },
  };
}

export async function confirmAutoRecordWritePermission(
  scopeId: string,
  configKey: string,
  abortSignal: AbortSignal,
  client = dynamoDbClient,
  TableName = tableName("ConfigOverridesTable"),
) {
  if (config.mock.enabled) return;
  await client.send(
    new TransactWriteItemsCommand({
      TransactItems: [serverAutoRecordGuard(TableName, scopeId, configKey)],
    }),
    { abortSignal },
  );
}

export async function createChannelAutoRecordOverrides(
  {
    serverScopeId,
    hasChannelDestination,
    enabled,
    destination,
  }: CreateChannelAutoRecordOverrides,
  client: DynamoDBClient = dynamoDbClient,
  TableName = tableName("ConfigOverridesTable"),
  abortSignal?: AbortSignal,
): Promise<boolean> {
  const items: TransactWriteItem[] = [
    serverAutoRecordGuard(TableName, serverScopeId, enabled.configKey),
    {
      Put: {
        TableName,
        Item: marshall(enabled),
        ConditionExpression: "attribute_not_exists(scopeId)",
      },
    },
    {
      Update: {
        TableName,
        Key: marshall({
          scopeId: destination.scopeId,
          configKey: destination.configKey,
        }),
        ConditionExpression: hasChannelDestination
          ? "#value = :channel"
          : "attribute_not_exists(scopeId)",
        UpdateExpression:
          "SET #value = if_not_exists(#value, :channel), updatedAt = if_not_exists(updatedAt, :at), updatedBy = if_not_exists(updatedBy, :by)",
        ExpressionAttributeNames: { "#value": "value" },
        ExpressionAttributeValues: marshall({
          ":channel": destination.value,
          ":at": destination.updatedAt,
          ":by": destination.updatedBy,
        }),
      },
    },
  ];
  if (!hasChannelDestination) {
    items.push({
      ConditionCheck: {
        TableName,
        Key: marshall({
          scopeId: serverScopeId,
          configKey: destination.configKey,
        }),
        ConditionExpression:
          "attribute_not_exists(scopeId) OR #value IN (:empty, :channel)",
        ExpressionAttributeNames: { "#value": "value" },
        ExpressionAttributeValues: marshall({
          ":empty": "",
          ":channel": destination.value,
        }),
      },
    });
  }
  try {
    await client.send(new TransactWriteItemsCommand({ TransactItems: items }), {
      abortSignal,
    });
    return true;
  } catch (error) {
    if (completeConditionalCancellation(error, items.length)) return false;
    throw error;
  }
}

async function getConfigOverride(
  scopeId: string,
  configKey: string,
  consistentRead?: boolean,
  abortSignal?: AbortSignal,
): Promise<ConfigOverrideRecord | undefined> {
  const params = {
    TableName: tableName("ConfigOverridesTable"),
    ConsistentRead: consistentRead,
    Key: marshall({ scopeId, configKey }),
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command, { abortSignal });
  if (result.Item) {
    return unmarshall(result.Item) as ConfigOverrideRecord;
  }
  return undefined;
}

// A stale browser must never re-enable a setting after another admin
// has turned it off or cleared its history.
export async function writeVersionedOverride(
  record: ConfigOverrideRecord,
  expectedEpoch: string | null,
  client?: DynamoDBClient,
  name?: string,
): Promise<boolean> {
  if (config.mock.enabled && !client) {
    const records = getMockStore().configOverrides;
    const id = `${record.scopeId}#${record.configKey}`;
    const current = records.get(id);
    if (
      expectedEpoch === null
        ? !!current
        : (current?.value as { epoch?: string } | undefined)?.epoch !==
          expectedEpoch
    )
      return false;
    records.set(id, record);
    return true;
  }
  const condition =
    expectedEpoch === null
      ? { ConditionExpression: "attribute_not_exists(scopeId)" }
      : {
          ConditionExpression: "#value.#epoch = :previous",
          ExpressionAttributeNames: { "#value": "value", "#epoch": "epoch" },
          ExpressionAttributeValues: marshall({ ":previous": expectedEpoch }),
        };
  try {
    await (client ?? dynamoDbClient).send(
      new PutItemCommand({
        TableName: name ?? tableName("ConfigOverridesTable"),
        Item: marshall(record),
        ...condition,
      }),
    );
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      error.name === "ConditionalCheckFailedException"
    )
      return false;
    throw error;
  }
}

export type ConfigOverridesRepository = {
  get: (
    scopeId: string,
    configKey: string,
    consistentRead?: boolean,
    abortSignal?: AbortSignal,
  ) => Promise<ConfigOverrideRecord | undefined>;
  listByScope: (
    scopeId: string,
    signal?: AbortSignal,
  ) => Promise<ConfigOverrideRecord[]>;
  listByScopePrefix: (scopePrefix: string) => Promise<ConfigOverrideRecord[]>;
  write: (record: ConfigOverrideRecord) => Promise<void>;
  createChannelAutoRecord: (
    input: CreateChannelAutoRecordOverrides,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  remove: (scopeId: string, configKey: string) => Promise<void>;
};

const realRepository: ConfigOverridesRepository = {
  get: getConfigOverride,
  listByScope: listConfigOverrides,
  listByScopePrefix: scanConfigOverridesByScopePrefix,
  write: writeConfigOverride,
  createChannelAutoRecord: (input, signal) =>
    createChannelAutoRecordOverrides(input, undefined, undefined, signal),
  remove: deleteConfigOverride,
};

const mockRepository: ConfigOverridesRepository = {
  async get(scopeId, configKey) {
    const record = getMockStore().configOverrides.get(
      `${scopeId}#${configKey}`,
    );
    return record;
  },
  async listByScope(scopeId, signal) {
    signal?.throwIfAborted();
    const items = Array.from(getMockStore().configOverrides.values()).filter(
      (record) => record.scopeId === scopeId,
    );
    return items;
  },
  async listByScopePrefix(scopePrefix) {
    const items = Array.from(getMockStore().configOverrides.values()).filter(
      (record) => record.scopeId.startsWith(scopePrefix),
    );
    return items;
  },
  async write(record) {
    getMockStore().configOverrides.set(
      `${record.scopeId}#${record.configKey}`,
      record,
    );
  },
  async createChannelAutoRecord({
    serverScopeId,
    hasChannelDestination,
    enabled,
    destination,
  }) {
    const records = getMockStore().configOverrides;
    const serverRule = records.get(`${serverScopeId}#${enabled.configKey}`);
    const enabledKey = `${enabled.scopeId}#${enabled.configKey}`;
    const destinationKey = `${destination.scopeId}#${destination.configKey}`;
    const configuredDestination = records.get(destinationKey);
    const serverDestination = records.get(
      `${serverScopeId}#${destination.configKey}`,
    );
    if (
      !hasChannelDestination &&
      serverDestination &&
      serverDestination.value !== "" &&
      serverDestination.value !== destination.value
    )
      return false;
    const wrongChannelDestination = hasChannelDestination
      ? configuredDestination?.value !== destination.value
      : Boolean(configuredDestination);
    if (
      (serverRule && serverRule.value !== false) ||
      records.has(enabledKey) ||
      wrongChannelDestination
    )
      return false;
    records.set(enabledKey, enabled);
    if (!configuredDestination) records.set(destinationKey, destination);
    return true;
  },
  async remove(scopeId, configKey) {
    getMockStore().configOverrides.delete(`${scopeId}#${configKey}`);
  },
};

export function getConfigOverridesRepository(): ConfigOverridesRepository {
  return config.mock.enabled ? mockRepository : realRepository;
}
