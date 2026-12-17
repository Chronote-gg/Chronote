import { GetItemCommand, PutItemCommand } from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { updateSavedMeetingAccess } from "../../src/repositories/savedMeetingAccessRepository";
import type { MeetingHistory } from "../../src/types/db";
import {
  createMeetingHistoryScratchTable,
  describeLocalDynamo,
  localDynamoClient,
} from "./localDynamo.fixture";

const key = {
  guildId: "100000000000000001",
  channelId_timestamp: "100000000000000002#2026-12-10T00:00:00Z",
};
const saved: MeetingHistory = {
  ...key,
  channelId: "100000000000000002",
  meetingId: "fixture",
  status: "complete",
  duration: 120,
  timestamp: "2026-12-10T00:00:00Z",
  participants: [],
  transcribeMeeting: true,
  generateNotes: true,
  notes: "fixture",
  updateDeliveryQueue: "meeting-update:v1",
  updateDeliveryDueAt: 100,
};

describeLocalDynamo("saved meeting access in DynamoDB", () => {
  const client = localDynamoClient();
  let table: Awaited<ReturnType<typeof createMeetingHistoryScratchTable>>;
  beforeEach(async () => {
    table = await createMeetingHistoryScratchTable(
      client,
      "saved-meeting-access",
    );
  });
  afterEach(async () => table.dispose());
  afterAll(() => client.destroy());

  const seed = (row: object) =>
    client.send(
      new PutItemCommand({
        TableName: table.TableName,
        Item: marshall(row),
      }),
    );
  const read = async () => {
    const { Item } = await client.send(
      new GetItemCommand({
        TableName: table.TableName,
        Key: marshall(key),
        ConsistentRead: true,
      }),
    );
    return Item ? unmarshall(Item) : undefined;
  };

  it("persists role-only restrictions and restores inherited access without retaining those grants", async () => {
    await seed(saved);
    const readers = {
      mode: "selected" as const,
      userIds: [],
      roleIds: ["role"],
    };
    expect(
      await updateSavedMeetingAccess(saved, readers, client, table.TableName),
    ).toBe(true);
    expect(await read()).toMatchObject({
      restrictedUserIds: [],
      readerRoleIds: ["role"],
      accessVersion: 1,
      accessPublicationPaused: true,
    });
    expect(
      await updateSavedMeetingAccess(
        { ...saved, accessVersion: 1 },
        { mode: "inherit", userIds: ["reader"], roleIds: [] },
        client,
        table.TableName,
      ),
    ).toBe(true);
    const row = await read();
    expect(row).not.toHaveProperty("restrictedUserIds");
    expect(row).toMatchObject({
      additionalReaderIds: ["reader"],
      accessVersion: 2,
    });
    expect(row?.readerRoleIds ?? []).toEqual([]);
  });

  it("adds readers without disturbing delivery for a meeting following defaults", async () => {
    await seed(saved);
    expect(
      await updateSavedMeetingAccess(
        saved,
        { mode: "inherit", userIds: ["person"], roleIds: ["role"] },
        client,
        table.TableName,
      ),
    ).toBe(true);
    const row = await read();
    expect(row).not.toHaveProperty("restrictedUserIds");
    expect(row).not.toHaveProperty("accessPublicationPaused");
    expect(row).toMatchObject({
      readerRoleIds: ["role"],
      additionalReaderIds: ["person"],
      updateDeliveryQueue: saved.updateDeliveryQueue,
    });
  });

  it("commits one concurrent restriction, clears pending publication, and increments the version on restore", async () => {
    await seed(saved);
    const first = ["100000000000000003"];
    const second = ["100000000000000004"];
    const results = await Promise.all([
      updateSavedMeetingAccess(saved, first, client, table.TableName),
      updateSavedMeetingAccess(saved, second, client, table.TableName),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const current = await read();
    expect(current).toMatchObject({
      restrictedUserIds: results[0] ? first : second,
      accessVersion: 1,
      accessPublicationPaused: true,
      notes: saved.notes,
    });
    expect(current).not.toHaveProperty("updateDeliveryQueue");
    expect(current).not.toHaveProperty("updateDeliveryDueAt");
    expect(
      await updateSavedMeetingAccess(saved, null, client, table.TableName),
    ).toBe(false);
    expect(
      await updateSavedMeetingAccess(
        { ...saved, accessVersion: 1 },
        null,
        client,
        table.TableName,
      ),
    ).toBe(true);
    expect(await read()).toMatchObject({
      accessVersion: 2,
      accessPublicationPaused: true,
      notes: saved.notes,
    });
    expect(await read()).not.toHaveProperty("restrictedUserIds");
    expect(await read()).not.toHaveProperty("updateDeliveryQueue");
  });

  it("permits access restriction when a previous delivery outcome is uncertain", async () => {
    const progress = { kind: "uncertain", attempt: { attemptId: "prior" } };
    const meeting = { ...saved, updateDelivery: { progress } };
    await seed(meeting);
    expect(
      await updateSavedMeetingAccess(
        meeting as MeetingHistory,
        [],
        client,
        table.TableName,
      ),
    ).toBe(true);
    expect(await read()).toMatchObject({
      accessVersion: 1,
      restrictedUserIds: [],
      accessPublicationPaused: true,
      updateDelivery: { progress },
    });
  });

  it("refuses a delivery claim acquired after the administrator read the meeting", async () => {
    await seed({
      ...saved,
      updateDelivery: { progress: { attempt: { attemptId: "racing" } } },
    });
    expect(
      await updateSavedMeetingAccess(saved, [], client, table.TableName),
    ).toBe(false);
    expect(await read()).not.toHaveProperty("restrictedUserIds");
  });
});
