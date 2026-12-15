/** @jest-environment node */
import {
  DynamoDBClient,
  GetItemCommand,
  QueryCommand,
  type QueryCommandOutput,
  ScanCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";
import { createDynamoMeetingFinishRepository } from "../../src/repositories/meetingFinishRepository";
import {
  FINISHER_INDEX,
  type FinisherReads,
} from "../../src/repositories/meetingFinisherScan";
import { LIFECYCLE } from "../../src/services/lifecycleTiming";
import {
  collect,
  historyRow,
  keyOf,
  NOW,
} from "./meetingFinishRepository.contract.fixture";

const tables = {
  meetingHistory: "synthetic-history",
  activeMeeting: "synthetic-lease",
};
const client = new DynamoDBClient({ region: "local" });
const nowMs = NOW * 1000;
const page = (
  CapacityUnits: number,
  Items: QueryCommandOutput["Items"] = [],
) => ({
  ConsumedCapacity: { CapacityUnits },
  Items,
});
const a = historyRow("first");
const b = historyRow("second");
const keys = (...rows: (typeof a)[]) => rows.map((row) => marshall(keyOf(row)));
const current = (row: typeof a) => ({
  Item: marshall(row, { removeUndefinedValues: true }),
  ConsumedCapacity: { CapacityUnits: 2 },
});
function fixture(enabled = true) {
  const clock = jest.spyOn(Date, "now").mockReturnValue(nowMs);
  const controller = new AbortController();
  const send = jest.fn<Promise<unknown>, Parameters<DynamoDBClient["send"]>>(
    async () => {
      throw new Error("unexpected request");
    },
  );
  jest.spyOn(client, "send").mockImplementation(send);
  const report = jest.fn<void, [FinisherReads]>();
  const { scan } = createDynamoMeetingFinishRepository(client, tables, enabled);
  const run = (signal = controller.signal) => collect(scan(signal, report));
  return { send, report, run, clock, controller };
}

async function afterStartup() {
  const world = fixture();
  world.send.mockResolvedValueOnce(page(100));
  await world.run();
  world.send.mockClear();
  world.report.mockClear();
  return world;
}

afterEach(() => jest.restoreAllMocks());
afterAll(() => client.destroy());

test("the default and rollback always use paginated strong scans", async () => {
  const { send, run, report } = fixture(false);
  const cursor = marshall(keyOf(a));
  send
    .mockResolvedValueOnce({ ...page(4), LastEvaluatedKey: cursor })
    .mockResolvedValueOnce(page(3, [marshall(b)]))
    .mockResolvedValueOnce({});
  expect(await run()).toEqual([b]);
  expect(send.mock.calls[1][0].input).toMatchObject({
    ExclusiveStartKey: cursor,
  });
  await run();
  expect(send.mock.calls.map(([command]) => command)).toEqual(
    Array(3).fill(expect.any(ScanCommand)),
  );
  expect(send.mock.calls[0][0].input).toMatchObject({
    ConsistentRead: true,
    ReturnConsumedCapacity: "TOTAL",
    FilterExpression: expect.stringContaining("#lifecycleVersion ="),
  });
  expect(report.mock.calls).toEqual([
    [{ source: "table", tableUnits: 7, indexUnits: 0 }],
    [{ source: "table", tableUnits: null, indexUnits: 0 }],
  ]);
});

test("query crosses empty pages and strongly confirms only primary keys before use", async () => {
  const { send, report, run, controller } = await afterStartup();
  const cursor = marshall({ ...keyOf(a), lifecycleVersion: 2 });
  const held = {
    ...b,
    finish: {
      phase: "process",
      attempts: 1,
      owner: "other",
      expiresAt: NOW + 10,
    },
  } as const;
  send
    .mockResolvedValueOnce({ ...page(0.5), LastEvaluatedKey: cursor })
    .mockResolvedValueOnce(page(1, keys(a, b)))
    .mockResolvedValueOnce(current({ ...a, status: "complete" }))
    .mockResolvedValueOnce(current(held));
  expect(await run()).toEqual([held]);
  const [first, second, get] = send.mock.calls;
  expect(first[0]).toBeInstanceOf(QueryCommand);
  expect(second[0].input).toMatchObject({
    TableName: tables.meetingHistory,
    IndexName: FINISHER_INDEX,
    ExclusiveStartKey: cursor,
    KeyConditionExpression: "#lifecycleVersion = :v0",
    ExpressionAttributeValues: expect.objectContaining({ ":v0": { N: "2" } }),
    ProjectionExpression: "#guildId, #channelId_timestamp",
    ReturnConsumedCapacity: "TOTAL",
  });
  expect(second[0].input).not.toHaveProperty("ConsistentRead");
  expect(get[0]).toBeInstanceOf(GetItemCommand);
  expect(get[0].input).toMatchObject({
    Key: marshall(keyOf(a)),
    ConsistentRead: true,
    ReturnConsumedCapacity: "TOTAL",
    ProjectionExpression: expect.stringContaining("#finishWorkerVersions"),
  });
  expect(get[0].input).not.toHaveProperty("IndexName");
  expect(
    send.mock.calls.every((call) => call[1]?.abortSignal === controller.signal),
  ).toBe(true);
  expect(report).toHaveBeenCalledWith({
    source: "index",
    tableUnits: 4,
    indexUnits: 1.5,
  });
});

test("revalidation excludes legacy, deleted and settled rows but retains old deliveries and render alarms", async () => {
  const { send, run } = await afterStartup();
  const recording = (id: string, failedAt?: number) =>
    historyRow(id, {
      status: "complete",
      recordingJob: {
        id,
        omittedAudio: [],
        state: failedAt ? "failed" : "pending",
        failedAt,
      },
    });
  const rows = [
    historyRow("legacy", { lifecycleVersion: undefined }),
    recording("expired", NOW - LIFECYCLE.abandonSeconds - 1),
    recording("boundary", NOW - LIFECYCLE.abandonSeconds),
    recording("pending"),
    historyRow("deliver", {
      status: "complete",
      finish: { phase: "deliver", attempts: 2 },
    }),
    historyRow("work", { status: "processing" }),
  ];
  send
    .mockResolvedValueOnce(page(1, keys(a, ...rows)))
    .mockResolvedValueOnce({});
  for (const row of rows) send.mockResolvedValueOnce(current(row));
  expect(await run()).toEqual(rows.slice(2));
});

test("the first scan and periodic repairs find history omitted by a lagging index", async () => {
  const { send, run, report, clock } = fixture();
  send
    .mockResolvedValueOnce(page(100, [marshall(a)]))
    .mockResolvedValueOnce(page(0.5))
    .mockResolvedValueOnce(page(100, [marshall(b)]));
  expect(await run()).toEqual([a]);
  clock.mockReturnValue(nowMs + LIFECYCLE.finisherRepairMs - 1);
  expect(await run()).toEqual([]);
  clock.mockReturnValue(nowMs + LIFECYCLE.finisherRepairMs);
  expect(await run()).toEqual([b]);
  expect(report.mock.calls.map(([usage]) => usage.source)).toEqual([
    "repair",
    "index",
    "repair",
  ]);
});

test("an interrupted repair stays pending through index queries until strong discovery succeeds", async () => {
  const { send, run, report, clock, controller, start } =
    await beforePeriodicRepair();
  send
    .mockImplementationOnce(async () => {
      controller.abort();
      return page(1);
    })
    .mockResolvedValueOnce(page(0.5))
    .mockResolvedValueOnce(page(80))
    .mockResolvedValueOnce(page(0.5));
  await run();
  expect(report).not.toHaveBeenCalled();
  const signal = new AbortController().signal;
  for (let tick = 1; tick <= 3; tick++) {
    clock.mockReturnValue(start + tick * LIFECYCLE.finisherScanMs);
    await run(signal);
  }
  expect(report.mock.calls).toEqual([
    [{ source: "index", tableUnits: 0, indexUnits: 0.5, repairPending: true }],
    [{ source: "repair", tableUnits: 80, indexUnits: 0 }],
    [{ source: "index", tableUnits: 0, indexUnits: 0.5 }],
  ]);
});

test("startup uses the second half of the pass and retries an interrupted page next tick", async () => {
  const { send, run, report, clock, controller } = fixture();
  const cursor = marshall(keyOf(a));
  send
    .mockImplementationOnce(async () => {
      clock.mockReturnValue(nowMs + LIFECYCLE.finisherScanTimeoutMs / 2);
      return { ...page(20), LastEvaluatedKey: cursor };
    })
    .mockImplementationOnce(async () => {
      controller.abort();
      return {
        ...page(1, [marshall(a)]),
        LastEvaluatedKey: marshall(keyOf(b)),
      };
    })
    .mockResolvedValueOnce(page(10, [marshall(a)]));
  expect(await run()).toEqual([]);
  expect(report).not.toHaveBeenCalled();
  clock.mockReturnValue(nowMs + LIFECYCLE.finisherScanMs);
  expect(await run(new AbortController().signal)).toEqual([a]);
  for (const [command] of send.mock.calls.slice(1)) {
    expect(command).toBeInstanceOf(ScanCommand);
    expect(command.input).toMatchObject({ ExclusiveStartKey: cursor });
  }
  expect(report.mock.calls).toEqual([
    [{ source: "repair", tableUnits: 10, indexUnits: 0 }],
  ]);
});

test("startup resumes on every tick until a strong scan establishes coverage", async () => {
  const { send, run, report, clock } = fixture();
  // Six slow pages need more than the five repair slots available in ten
  // minutes if we interleave index reads before the first full pass.
  const cursors = Array.from({ length: 6 }, (_, i) =>
    marshall(keyOf(historyRow(`row-${i}`))),
  );
  for (const [tick, cursor] of cursors.entries()) {
    const start = nowMs + tick * LIFECYCLE.finisherScanMs;
    clock.mockReturnValue(start);
    send.mockImplementationOnce(async () => {
      clock.mockReturnValue(
        start + LIFECYCLE.finisherScanTimeoutMs - LIFECYCLE.finisherLeaseReadMs,
      );
      return { ...page(20), LastEvaluatedKey: cursor };
    });
    await run();
    expect(send.mock.calls[tick][0]).toBeInstanceOf(ScanCommand);
    if (tick)
      expect(send.mock.calls[tick][0].input).toMatchObject({
        ExclusiveStartKey: cursors[tick - 1],
      });
    expect(report).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: "repair", repairPending: true }),
    );
  }
  clock.mockReturnValue(nowMs + cursors.length * LIFECYCLE.finisherScanMs);
  send
    .mockResolvedValueOnce(page(5, [marshall(a)]))
    .mockResolvedValueOnce(page(0.5));
  expect(await run()).toEqual([a]);
  expect(report).toHaveBeenLastCalledWith({
    source: "repair",
    tableUnits: 5,
    indexUnits: 0,
  });
  clock.mockReturnValue(
    nowMs + (cursors.length + 1) * LIFECYCLE.finisherScanMs,
  );
  await run();
  expect(send.mock.calls.at(-1)?.[0]).toBeInstanceOf(QueryCommand);
});

async function beforePeriodicRepair() {
  const world = await afterStartup();
  const start = nowMs + LIFECYCLE.finisherRepairMs;
  world.clock.mockReturnValue(start);
  return { ...world, start };
}

test("a long repair yields to discovery and resumes after its last complete page", async () => {
  const { send, run, report, clock, start } = await beforePeriodicRepair();
  const cursor = marshall(keyOf(a));
  send
    .mockImplementationOnce(async () => {
      clock.mockReturnValue(start + LIFECYCLE.finisherScanTimeoutMs - 1);
      return { ...page(80, [marshall(a)]), LastEvaluatedKey: cursor };
    })
    .mockResolvedValueOnce(page(0.5))
    .mockResolvedValueOnce(page(20, [marshall(b)]))
    .mockResolvedValueOnce(page(90));
  expect(await run()).toEqual([a]);
  expect(send).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(start + LIFECYCLE.finisherScanMs);
  await run();
  expect(send.mock.calls[1][0]).toBeInstanceOf(QueryCommand);
  clock.mockReturnValue(start + 2 * LIFECYCLE.finisherScanMs);
  expect(await run()).toEqual([b]);
  expect(send.mock.calls[2][0].input).toMatchObject({
    ExclusiveStartKey: cursor,
  });
  clock.mockReturnValue(
    start + 2 * LIFECYCLE.finisherScanMs + LIFECYCLE.finisherRepairMs,
  );
  await run();
  expect(send.mock.calls[3][0].input).not.toMatchObject({
    ExclusiveStartKey: cursor,
  });
  expect(report.mock.calls.map(([r]) => [r.source, !!r.repairPending])).toEqual(
    [
      ["repair", true],
      ["index", true],
      ["repair", false],
      ["repair", false],
    ],
  );
});

test("a failed index restarts strong fallback at the beginning during a partial repair", async () => {
  const { send, run, clock, start } = await beforePeriodicRepair();
  send
    .mockImplementationOnce(async () => {
      clock.mockReturnValue(start + LIFECYCLE.finisherScanTimeoutMs - 1);
      return { ...page(50), LastEvaluatedKey: marshall(keyOf(a)) };
    })
    .mockRejectedValueOnce(new Error("index unavailable"))
    .mockResolvedValueOnce(page(100, [marshall(a)]));
  await run();
  clock.mockReturnValue(start + LIFECYCLE.finisherScanMs);
  expect(await run()).toEqual([a]);
  expect(send.mock.calls[2][0]).toBeInstanceOf(ScanCommand);
  expect(send.mock.calls[2][0].input).not.toMatchObject({
    ExclusiveStartKey: marshall(keyOf(a)),
  });
});

test("a later index page fails over without offering the same meeting twice", async () => {
  const { send, run, report } = await afterStartup();
  send
    .mockResolvedValueOnce({
      ...page(1, keys(a)),
      LastEvaluatedKey: marshall(keyOf(a)),
    })
    .mockResolvedValueOnce(current(a))
    .mockRejectedValueOnce(new Error("query failed"))
    .mockResolvedValueOnce(page(100, [marshall(a), marshall(b)]));
  expect(await run()).toEqual([a, b]);
  expect(report).toHaveBeenCalledWith({
    source: "fallback",
    tableUnits: 102,
    indexUnits: 1,
  });
});

test("a failed strong confirmation triggers repair and never yields unchecked work", async () => {
  const { send, run, report } = await afterStartup();
  send
    .mockResolvedValueOnce(page(1, keys(a)))
    .mockRejectedValueOnce(new Error("read denied"))
    .mockResolvedValueOnce(page(80, [marshall(b)]));
  expect(await run()).toEqual([b]);
  expect(report).toHaveBeenCalledWith({
    source: "fallback",
    tableUnits: 80,
    indexUnits: 1,
  });
});

test("an unavailable index followed by a failed repair cannot report completion", async () => {
  const { send, run, report } = await afterStartup();
  send
    .mockRejectedValueOnce(new Error("index unavailable"))
    .mockRejectedValueOnce(new Error("table unavailable"));
  await expect(run()).rejects.toThrow("table unavailable");
  expect(report).not.toHaveBeenCalled();
});

test("abort during confirmation yields no stale work or completion and repairs next tick", async () => {
  const { send, run, report, controller } = await afterStartup();
  send
    .mockResolvedValueOnce(page(1, keys(a, b)))
    .mockImplementationOnce(async () => {
      controller.abort();
      return current(a);
    });
  expect(await run()).toEqual([]);
  expect(send).toHaveBeenCalledTimes(2);
  expect(report).not.toHaveBeenCalled();
  send.mockResolvedValueOnce(page(100, [marshall(b)]));
  expect(await run(new AbortController().signal)).toEqual([b]);
  expect(send.mock.calls[2][0]).toBeInstanceOf(ScanCommand);
});
