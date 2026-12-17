import {
  type AttributeValue,
  DeleteItemCommand,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  ScanCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import type {
  AutoRecordSettings,
  ChannelContext,
  ConfigOverrideRecord,
  GuildInstaller,
  OnboardingState,
  ServerContext,
} from "../types/db";
import { dynamoDbClient, tableName } from "./dynamoClient";
import { isConditionalCheckFailed } from "./dynamoConditionFailure";

// Write AutoRecordSettings
export async function writeAutoRecordSetting(
  setting: AutoRecordSettings,
): Promise<void> {
  const params = {
    TableName: tableName("AutoRecordSettingsTable"),
    Item: marshall(setting, { removeUndefinedValues: true }),
  };
  const command = new PutItemCommand(params);
  await dynamoDbClient.send(command);
}

// Get specific AutoRecordSetting
export async function getAutoRecordSetting(
  guildId: string,
  channelId: string,
): Promise<AutoRecordSettings | undefined> {
  const params = {
    TableName: tableName("AutoRecordSettingsTable"),
    Key: marshall({ guildId, channelId }),
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Item) {
    return unmarshall(result.Item) as AutoRecordSettings;
  }
  return undefined;
}

function guildSettingsQuery(
  table: "AutoRecordSettingsTable" | "ChannelContextTable",
  guildId: string,
) {
  return new QueryCommand({
    TableName: tableName(table),
    KeyConditionExpression: "guildId = :guildId",
    ExpressionAttributeValues: marshall({ ":guildId": guildId }),
  });
}

function autoRecordSettingsFromItems(
  items: Record<string, AttributeValue>[] | undefined,
): AutoRecordSettings[] {
  return (items ?? []).map((item) => unmarshall(item) as AutoRecordSettings);
}

export async function getAllAutoRecordSettings(
  guildId: string,
): Promise<AutoRecordSettings[]> {
  const command = guildSettingsQuery("AutoRecordSettingsTable", guildId);
  const result = await dynamoDbClient.send(command);
  return autoRecordSettingsFromItems(result.Items);
}

export async function scanAutoRecordSettings(): Promise<AutoRecordSettings[]> {
  const items: AutoRecordSettings[] = [];
  let lastKey: Record<string, AttributeValue> | undefined;

  do {
    const params = {
      TableName: tableName("AutoRecordSettingsTable"),
      ExclusiveStartKey: lastKey,
    };
    const command = new ScanCommand(params);
    const result = await dynamoDbClient.send(command);
    items.push(...autoRecordSettingsFromItems(result.Items));
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);

  return items;
}

// Delete AutoRecordSetting
export async function deleteAutoRecordSetting(
  guildId: string,
  channelId: string,
): Promise<void> {
  const params = {
    TableName: tableName("AutoRecordSettingsTable"),
    Key: marshall({ guildId, channelId }),
  };
  const command = new DeleteItemCommand(params);
  await dynamoDbClient.send(command);
}

// Scan for all guilds with recordAll enabled
export async function scanAutoRecordSettingsForRecordAll(): Promise<
  AutoRecordSettings[]
> {
  const params = {
    TableName: tableName("AutoRecordSettingsTable"),
    FilterExpression: "recordAll = :recordAll AND enabled = :enabled",
    ExpressionAttributeValues: marshall({
      ":recordAll": true,
      ":enabled": true,
    }),
  };
  const command = new ScanCommand(params);
  const result = await dynamoDbClient.send(command);
  return autoRecordSettingsFromItems(result.Items);
}

// Server Context operations
export async function writeServerContext(
  context: ServerContext,
): Promise<void> {
  const params = {
    TableName: tableName("ServerContextTable"),
    Item: marshall(context, { removeUndefinedValues: true }),
  };
  const command = new PutItemCommand(params);
  await dynamoDbClient.send(command);
}

export async function getServerContext(
  guildId: string,
): Promise<ServerContext | undefined> {
  const params = {
    TableName: tableName("ServerContextTable"),
    Key: marshall({ guildId }),
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Item) {
    return unmarshall(result.Item) as ServerContext;
  }
  return undefined;
}

export async function deleteServerContext(guildId: string): Promise<void> {
  const params = {
    TableName: tableName("ServerContextTable"),
    Key: marshall({ guildId }),
  };
  const command = new DeleteItemCommand(params);
  await dynamoDbClient.send(command);
}

// Channel Context operations
export async function writeChannelContext(
  context: ChannelContext,
): Promise<void> {
  const params = {
    TableName: tableName("ChannelContextTable"),
    Item: marshall(context, { removeUndefinedValues: true }),
  };
  const command = new PutItemCommand(params);
  await dynamoDbClient.send(command);
}

export async function getChannelContext(
  guildId: string,
  channelId: string,
): Promise<ChannelContext | undefined> {
  const params = {
    TableName: tableName("ChannelContextTable"),
    Key: marshall({ guildId, channelId }),
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Item) {
    return unmarshall(result.Item) as ChannelContext;
  }
  return undefined;
}

export async function getAllChannelContexts(
  guildId: string,
): Promise<ChannelContext[]> {
  const command = guildSettingsQuery("ChannelContextTable", guildId);
  const result = await dynamoDbClient.send(command);
  if (result.Items) {
    return result.Items.map((item) => unmarshall(item) as ChannelContext);
  }
  return [];
}

export async function scanChannelContexts(): Promise<ChannelContext[]> {
  const items: ChannelContext[] = [];
  let lastKey: Record<string, AttributeValue> | undefined;

  do {
    const params = {
      TableName: tableName("ChannelContextTable"),
      ExclusiveStartKey: lastKey,
    };
    const command = new ScanCommand(params);
    const result = await dynamoDbClient.send(command);
    if (result.Items) {
      items.push(
        ...result.Items.map((item) => unmarshall(item) as ChannelContext),
      );
    }
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);

  return items;
}

export async function deleteChannelContext(
  guildId: string,
  channelId: string,
): Promise<void> {
  const params = {
    TableName: tableName("ChannelContextTable"),
    Key: marshall({ guildId, channelId }),
  };
  const command = new DeleteItemCommand(params);
  await dynamoDbClient.send(command);
}

export async function scanServerContexts(): Promise<ServerContext[]> {
  const items: ServerContext[] = [];
  let lastKey: Record<string, AttributeValue> | undefined;

  do {
    const params = {
      TableName: tableName("ServerContextTable"),
      ExclusiveStartKey: lastKey,
    };
    const command = new ScanCommand(params);
    const result = await dynamoDbClient.send(command);
    if (result.Items) {
      items.push(
        ...result.Items.map((item) => unmarshall(item) as ServerContext),
      );
    }
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);

  return items;
}

// Config Overrides operations
export async function writeConfigOverride(
  record: ConfigOverrideRecord,
): Promise<void> {
  const params = {
    TableName: tableName("ConfigOverridesTable"),
    Item: marshall(record, { removeUndefinedValues: true }),
  };
  const command = new PutItemCommand(params);
  await dynamoDbClient.send(command);
}

export async function deleteConfigOverride(
  scopeId: string,
  configKey: string,
): Promise<void> {
  const params = {
    TableName: tableName("ConfigOverridesTable"),
    Key: marshall({ scopeId, configKey }),
  };
  const command = new DeleteItemCommand(params);
  await dynamoDbClient.send(command);
}

export async function listConfigOverrides(
  scopeId: string,
  signal?: AbortSignal,
): Promise<ConfigOverrideRecord[]> {
  const rows: ConfigOverrideRecord[] = [];
  let lastKey: Record<string, AttributeValue> | undefined;
  do {
    signal?.throwIfAborted();
    const command = new QueryCommand({
      TableName: tableName("ConfigOverridesTable"),
      KeyConditionExpression: "scopeId = :scopeId",
      ExpressionAttributeValues: marshall({ ":scopeId": scopeId }),
      ConsistentRead: scopeId.startsWith("server#"),
      ExclusiveStartKey: lastKey,
    });
    const result = await dynamoDbClient.send(command, { abortSignal: signal });
    signal?.throwIfAborted();
    for (const item of result.Items ?? [])
      rows.push(unmarshall(item) as ConfigOverrideRecord);
    lastKey = result.LastEvaluatedKey;
  } while (lastKey && Object.keys(lastKey).length);
  return rows;
}

export async function scanConfigOverridesByScopePrefix(
  scopePrefix: string,
): Promise<ConfigOverrideRecord[]> {
  const items: ConfigOverrideRecord[] = [];
  let lastKey: Record<string, AttributeValue> | undefined;

  do {
    const params = {
      TableName: tableName("ConfigOverridesTable"),
      FilterExpression: "begins_with(#scopeId, :scopePrefix)",
      ExpressionAttributeNames: {
        "#scopeId": "scopeId",
      },
      ExpressionAttributeValues: marshall({
        ":scopePrefix": scopePrefix,
      }),
      ExclusiveStartKey: lastKey,
    };
    const command = new ScanCommand(params);
    const result = await dynamoDbClient.send(command);
    if (result.Items) {
      items.push(
        ...result.Items.map((item) => unmarshall(item) as ConfigOverrideRecord),
      );
    }
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);

  return items;
}

// Guild installer mapping
export async function writeGuildInstaller(
  installer: GuildInstaller,
): Promise<void> {
  const params = {
    TableName: tableName("InstallerTable"),
    Item: marshall(installer),
  };
  const command = new PutItemCommand(params);
  await dynamoDbClient.send(command);
}

export async function writeGuildInstallerIfAbsent(
  installer: GuildInstaller,
): Promise<boolean> {
  const command = new PutItemCommand({
    TableName: tableName("InstallerTable"),
    Item: marshall(installer),
    ConditionExpression: "attribute_not_exists(guildId)",
  });
  try {
    await dynamoDbClient.send(command);
    return true;
  } catch (error) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

export async function writeGuildInstallerForMembership(
  installer: GuildInstaller,
  joinedAt: string,
): Promise<boolean> {
  const command = new PutItemCommand({
    TableName: tableName("InstallerTable"),
    Item: marshall(installer),
    // Compare atomically so an old membership callback cannot replace a newer one.
    ConditionExpression:
      "attribute_not_exists(guildId) OR installedAt < :joinedAt",
    ExpressionAttributeValues: marshall({ ":joinedAt": joinedAt }),
  });
  try {
    await dynamoDbClient.send(command);
    return true;
  } catch (error) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

export async function deleteGuildInstaller(
  guildId: string,
  removedAt: string,
): Promise<void> {
  const command = new DeleteItemCommand({
    TableName: tableName("InstallerTable"),
    Key: marshall({ guildId }),
    // A delayed removal must not erase a subsequent installation.
    ConditionExpression: "installedAt <= :removedAt",
    ExpressionAttributeValues: marshall({ ":removedAt": removedAt }),
  });
  try {
    await dynamoDbClient.send(command);
  } catch (error) {
    if (isConditionalCheckFailed(error)) return;
    throw error;
  }
}

export async function getGuildInstaller(
  guildId: string,
): Promise<GuildInstaller | undefined> {
  const params = {
    TableName: tableName("InstallerTable"),
    Key: marshall({ guildId }),
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Item) {
    return unmarshall(result.Item) as GuildInstaller;
  }
  return undefined;
}

// Onboarding state helpers
export async function writeOnboardingState(
  state: OnboardingState,
): Promise<void> {
  const params = {
    TableName: tableName("OnboardingStateTable"),
    Item: marshall(state, { removeUndefinedValues: true }),
  };
  const command = new PutItemCommand(params);
  await dynamoDbClient.send(command);
}

export async function getOnboardingState(
  guildId: string,
  userId: string,
): Promise<OnboardingState | undefined> {
  const params = {
    TableName: tableName("OnboardingStateTable"),
    Key: marshall({ guildId, userId }),
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command);
  if (result.Item) {
    return unmarshall(result.Item) as OnboardingState;
  }
  return undefined;
}

export async function deleteOnboardingState(
  guildId: string,
  userId: string,
): Promise<void> {
  const params = {
    TableName: tableName("OnboardingStateTable"),
    Key: marshall({ guildId, userId }),
  };
  const command = new DeleteItemCommand(params);
  await dynamoDbClient.send(command);
}
