/** @jest-environment node */
import { setTimeout as sleep } from "node:timers/promises";
import {
  DescribeTableCommand,
  PutItemCommand,
  UpdateTableCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";
import {
  createFinisherScan,
  FINISHER_INDEX,
  needsFinisher,
  type FinisherReads,
} from "../../src/repositories/meetingFinisherScan";
import { LIFECYCLE } from "../../src/services/lifecycleTiming";
import {
  createMeetingHistoryScratchTable,
  describeLocalDynamo,
  localDynamoClient,
} from "./localDynamo.fixture";
import {
  collect,
  historyRow,
} from "./meetingFinishRepository.contract.fixture";

describeLocalDynamo("indexed meeting finisher", () => {
  const client = localDynamoClient();
  afterAll(() => client.destroy());

  async function waitForIndex(TableName: string) {
    const deadline = Date.now() + 10_000;
    let retriesLeft = 2;
    while (Date.now() < deadline) {
      try {
        const { Table } = await client.send(
          new DescribeTableCommand({ TableName }),
        );
        const index = Table?.GlobalSecondaryIndexes?.find(
          (entry) => entry.IndexName === FINISHER_INDEX,
        );
        if (index?.IndexStatus === "ACTIVE") return;
      } catch (error) {
        // DynamoDB Local can count the new index before SQLite adds its column.
        if (
          !(error instanceof Error) ||
          error.name !== "InternalFailure" ||
          retriesLeft === 0
        )
          throw error;
        retriesLeft -= 1;
      }
      await sleep(50);
    }
    throw new Error("Local lifecycle index did not become active");
  }

  test("an index added after captures finds the same work as strong repair without copying content", async () => {
    const { TableName, dispose } = await createMeetingHistoryScratchTable(
      client,
      "finisher",
    );
    const now = Math.floor(Date.now() / 1000);
    const job = { id: "job", omittedAudio: [], rendererVersion: "5" };
    const done = { status: "complete" } as const;
    const pending = historyRow("pending", {
      ...done,
      recordingJob: { ...job, state: "pending" },
    });
    const marked = [
      historyRow("starting", { status: "starting" }),
      historyRow("capture"),
      historyRow("processing", { status: "processing" }),
      historyRow("retry", {
        ...done,
        finish: { phase: "deliver", attempts: 1, nextAttemptAt: now + 600 },
      }),
      historyRow("recent", {
        ...done,
        recordingJob: { ...job, state: "failed", failedAt: now - 10 },
      }),
    ];
    const ignored = [
      historyRow("legacy", { lifecycleVersion: undefined }),
      historyRow("settled", { ...done, notes: "synthetic content" }),
      historyRow("old", {
        ...done,
        recordingJob: {
          ...job,
          state: "failed",
          failedAt: now - LIFECYCLE.abandonSeconds - 100,
        },
      }),
    ];
    const put = (row: ReturnType<typeof historyRow>) =>
      client.send(
        new PutItemCommand({
          TableName,
          Item: marshall(row, { removeUndefinedValues: true }),
        }),
      );
    try {
      for (const row of [...marked, ...ignored]) await put(row);
      // Force a multi-page history scan even with a narrow ProjectionExpression.
      for (let group = 0; group < 8; group++) {
        await Promise.all(
          Array.from({ length: 8 }, (_, index) =>
            put(
              historyRow("archive-" + group + "-" + index, {
                ...done,
                notes: "x".repeat(18_000),
              }),
            ),
          ),
        );
      }
      await client.send(
        new UpdateTableCommand({
          TableName,
          AttributeDefinitions: [
            { AttributeName: "lifecycleVersion", AttributeType: "N" },
          ],
          GlobalSecondaryIndexUpdates: [
            {
              Create: {
                IndexName: FINISHER_INDEX,
                KeySchema: [
                  { AttributeName: "lifecycleVersion", KeyType: "HASH" },
                ],
                Projection: {
                  ProjectionType: "INCLUDE",
                  NonKeyAttributes: ["status", "finish", "recordingJob"],
                },
              },
            },
          ],
        }),
      );
      await waitForIndex(TableName);
      const scan = createFinisherScan(client, TableName, true);
      const reads: FinisherReads[] = [];
      const run = () =>
        collect(
          scan(new AbortController().signal, (usage) => reads.push(usage)),
        );
      const initial = await run();
      expect(initial.map((row) => row.meetingId).sort()).toEqual(
        marked.map((row) => row.meetingId).sort(),
      );
      await put(pending);
      const indexed = await run();
      const fullScan = createFinisherScan(client, TableName, false);
      const full = await collect(fullScan(new AbortController().signal));
      const expected = [...marked, pending, ...ignored]
        .filter((row) => needsFinisher(row, now - LIFECYCLE.abandonSeconds))
        .map((row) => row.meetingId)
        .sort();
      expect(full.map((row) => row.meetingId).sort()).toEqual(expected);
      expect(indexed).toHaveLength(full.length);
      expect(indexed).toEqual(expect.arrayContaining(full));
      expect(reads.map((usage) => usage.source)).toEqual(["repair", "index"]);
      const [repair, query] = reads;
      const indexedUnits =
        (query.tableUnits ?? Infinity) + (query.indexUnits ?? Infinity);
      expect(indexedUnits).toBeLessThan((repair.tableUnits ?? 0) / 10);
      expect(indexed).toHaveLength(initial.length + 1);
      expect(indexed).toEqual(expect.arrayContaining(initial));
      expect(indexed).toContainEqual(
        expect.objectContaining({ recordingJob: pending.recordingJob }),
      );
      for (const row of indexed) expect(row).not.toHaveProperty("participants");
    } finally {
      await dispose();
    }
  });
});
