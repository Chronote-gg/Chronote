import { GetItemCommand, PutItemCommand } from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { CONFIG_KEYS } from "../../src/config/keys";
import {
  writeVersionedOverride,
  confirmAutoRecordWritePermission,
  createChannelAutoRecordOverrides,
} from "../../src/repositories/configOverridesRepository";
import type { ConfigOverrideRecord } from "../../src/types/db";
import {
  createScratchTable,
  describeLocalDynamo,
  localDynamoClient,
} from "./localDynamo.fixture";

const serverScopeId = "server#sandbox";
const channelScope = "channel#sandbox#voice";
const record = (
  scopeId: string,
  configKey: string,
  value: unknown,
): ConfigOverrideRecord => ({
  scopeId,
  configKey,
  value,
  updatedAt: "2026-12-04T00:00:00.000Z",
  updatedBy: "fixture",
});
const enabled = record(channelScope, CONFIG_KEYS.autorecord.enabled, true);
const destination = record(channelScope, CONFIG_KEYS.notes.channelId, "notes");
const serverEnabled = record(
  serverScopeId,
  CONFIG_KEYS.autorecord.enabled,
  true,
);
const inherited = record(
  serverScopeId,
  CONFIG_KEYS.notes.channelId,
  "elsewhere",
);
const competing = record(
  channelScope,
  CONFIG_KEYS.notes.channelId,
  "elsewhere",
);

describeLocalDynamo("auto-record conditional config transaction", () => {
  const client = localDynamoClient();
  let table: Awaited<ReturnType<typeof createScratchTable>>;
  beforeEach(async () => {
    table = await createScratchTable(client, "autorecord-settings", {
      AttributeDefinitions: [
        { AttributeName: "scopeId", AttributeType: "S" },
        { AttributeName: "configKey", AttributeType: "S" },
      ],
      KeySchema: [
        { AttributeName: "scopeId", KeyType: "HASH" },
        { AttributeName: "configKey", KeyType: "RANGE" },
      ],
    });
  });
  afterEach(async () => table.dispose());
  afterAll(() => client.destroy());

  const seed = (item: ConfigOverrideRecord) =>
    client.send(
      new PutItemCommand({ TableName: table.TableName, Item: marshall(item) }),
    );
  const read = async ({ scopeId, configKey }: ConfigOverrideRecord) => {
    const result = await client.send(
      new GetItemCommand({
        TableName: table.TableName,
        Key: marshall({ scopeId, configKey }),
        ConsistentRead: true,
      }),
    );
    return result.Item ? unmarshall(result.Item) : undefined;
  };
  const create = (hasChannelDestination = false) =>
    createChannelAutoRecordOverrides(
      { serverScopeId, enabled, destination, hasChannelDestination },
      client,
      table.TableName,
    );

  it("only one admin can change memory from the same starting policy", async () => {
    const make = (epoch: string) =>
      record(serverScopeId, "context.meetingMemory", { epoch });
    const write = (epoch: string, was: string | null) =>
      writeVersionedOverride(make(epoch), was, client, table.TableName);
    expect(await write("one", null)).toBe(true);
    expect(await write("stale", null)).toBe(false);
    const results = await Promise.all([
      write("two", "one"),
      write("three", "one"),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await write("four", "one")).toBe(false);
    expect(await read(make("four"))).toEqual(
      make(results[0] ? "two" : "three"),
    );
  });

  it("probes the conditional permission without creating any setting", async () => {
    await confirmAutoRecordWritePermission(
      serverScopeId,
      CONFIG_KEYS.autorecord.enabled,
      new AbortController().signal,
      client,
      table.TableName,
    );
    expect(await read(serverEnabled)).toBeUndefined();
    expect(await read(enabled)).toBeUndefined();
  });

  it("creates the pair atomically and refuses a duplicate", async () => {
    expect(await create()).toBe(true);
    expect(await read(enabled)).toEqual(enabled);
    expect(await read(destination)).toEqual(destination);
    expect(await create()).toBe(false);
  });

  it.each([serverEnabled, inherited, competing])(
    "refuses existing conflicting row $scopeId / $configKey",
    async (item) => {
      await seed(item);
      expect(await create()).toBe(false);
      expect(await read(enabled)).toBeUndefined();
      expect(await read(item)).toEqual(item);
    },
  );

  it("refuses to replace a matching destination created after eligibility was read", async () => {
    const existing = { ...destination, updatedBy: "new-editor" };
    await seed(existing);
    expect(await create()).toBe(false);
    expect(await read(enabled)).toBeUndefined();
    expect(await read(destination)).toEqual(existing);
  });

  it("preserves an explicitly matching channel destination and its metadata", async () => {
    const existing = { ...destination, updatedBy: "previous-editor" };
    await seed(existing);
    await seed(inherited);
    expect(await create(true)).toBe(true);
    expect(await read(destination)).toEqual(existing);
  });

  it("refuses the write if the matching channel override was removed before commit", async () => {
    await seed(inherited);
    expect(await create(true)).toBe(false);
    expect(await read(enabled)).toBeUndefined();
    expect(await read(destination)).toBeUndefined();
  });
});
