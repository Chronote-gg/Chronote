import {
  type DynamoDBClient,
  GetItemCommand,
  type GetItemCommandOutput,
  type ScanCommandOutput,
  paginateQuery,
  paginateScan,
} from "@aws-sdk/client-dynamodb";
import { unmarshall } from "@aws-sdk/util-dynamodb";
import { LIFECYCLE } from "../services/lifecycleTiming";
import type { MeetingHistory } from "../types/db";
import { MEETING_STATUS, type MeetingStatus } from "../types/meetingLifecycle";
import { Expression } from "./meetingFinishExpression";

export const FINISHER_INDEX = "FinisherLifecycleIndex";
export const LIFECYCLE_VERSION = 2;
export const LIVE_STATUSES: readonly MeetingStatus[] = [
  MEETING_STATUS.STARTING,
  MEETING_STATUS.IN_PROGRESS,
];
export const OPEN_STATUSES: readonly MeetingStatus[] = [
  ...LIVE_STATUSES,
  MEETING_STATUS.PROCESSING,
];
export const isOpen = (status: MeetingStatus | undefined) =>
  status !== undefined && OPEN_STATUSES.includes(status);
export const isLive = (status: MeetingStatus | undefined) =>
  status !== undefined && LIVE_STATUSES.includes(status);

export const FINISHER_ROW_FIELDS = [
  "guildId",
  "channelId_timestamp",
  "meetingId",
  "status",
  "timestamp",
  "updatedAt",
  "lifecycleVersion",
  "finish",
  "ownerInstanceId",
  "recordingJob",
  "finishWorkerVersions",
  "checkpoint",
  "transcriptS3Key",
] as const satisfies readonly (keyof MeetingHistory)[];
export type FinisherRow = Pick<
  MeetingHistory,
  (typeof FINISHER_ROW_FIELDS)[number]
>;

export type FinisherReads = {
  source: "table" | "repair" | "index" | "fallback";
  repairPending?: true;
  indexUnits: number | null;
  tableUnits: number | null;
};

export type FinisherScan = (
  signal: AbortSignal,
  report?: (reads: FinisherReads) => void,
) => AsyncIterable<FinisherRow>;

export const recordingAlarmSince = () =>
  Math.floor(Date.now() / 1000) - LIFECYCLE.abandonSeconds;

export function needsFinisher(row: FinisherRow, since: number) {
  return (
    row.lifecycleVersion === LIFECYCLE_VERSION &&
    (isOpen(row.status) ||
      row.finish !== undefined ||
      row.recordingJob?.state === "pending" ||
      (row.recordingJob?.failedAt !== undefined &&
        row.recordingJob.failedAt >= since))
  );
}

// Keep the query and the periodic strong repair on the same selection rule.
// Timestamps on the meeting itself cannot bound retries of old publications.
function candidates(e: Expression, since: number) {
  const recentFailure = `${e.path("recordingJob", "failedAt")} >= ${e.value(since)}`;
  const pending = `${e.path("recordingJob", "state")} = ${e.value("pending")}`;
  return `(${e.path("status")} IN (${e.list(OPEN_STATUSES)}) OR attribute_exists(${e.path("finish")}) OR ${pending} OR ${recentFailure})`;
}

function projection(e: Expression) {
  return FINISHER_ROW_FIELDS.map((field) => e.path(field)).join(", ");
}

function units(total: number | null, consumed: number | undefined) {
  return total === null || consumed === undefined ? null : total + consumed;
}

type Pass = {
  signal: AbortSignal;
  since: number;
  reads: FinisherReads;
  emitted: Set<string>;
};

const identity = (row: Pick<FinisherRow, "guildId" | "channelId_timestamp">) =>
  JSON.stringify([row.guildId, row.channelId_timestamp]);

// Only a current, actionable row may enter this pass. Keep the keys across
// a fallback scan so a failed query cannot offer the same meeting twice.
function takeCandidate(
  item: GetItemCommandOutput["Item"],
  { since, emitted }: Pass,
) {
  if (!item) return;
  const row = unmarshall(item) as FinisherRow;
  const id = identity(row);
  if (!needsFinisher(row, since) || emitted.has(id)) return;
  emitted.add(id);
  return row;
}

function* scanRows(page: ScanCommandOutput, { signal, emitted }: Pass) {
  for (const item of page.Items ?? []) {
    if (signal.aborted) return;
    const row = unmarshall(item) as FinisherRow;
    if (!emitted.has(identity(row))) yield row;
  }
}

export function createFinisherScan(
  client: DynamoDBClient,
  TableName: string,
  useIndex: boolean,
): FinisherScan {
  let repairAt = 0;
  let repairPending = false;
  let firstRepair = true;
  let repairCursor: ScanCommandOutput["LastEvaluatedKey"];

  async function* strongScan(pass: Pass) {
    const { signal, since, reads } = pass;
    const e = new Expression();
    // Leave time for a bounded lease read before the hard deadline on startup.
    // Later repairs yield earlier. A fallback still covers the entire table.
    const scheduled = reads.source === "repair";
    const budget = firstRepair
      ? LIFECYCLE.finisherScanTimeoutMs - LIFECYCLE.finisherLeaseReadMs
      : LIFECYCLE.finisherScanTimeoutMs / 2;
    const pauseAt = Date.now() + budget;
    const pages = paginateScan(
      { client, startingToken: scheduled ? repairCursor : undefined },
      {
        TableName,
        ConsistentRead: true,
        ReturnConsumedCapacity: "TOTAL",
        FilterExpression: `${e.path("lifecycleVersion")} = ${e.value(LIFECYCLE_VERSION)} AND ${candidates(e, since)}`,
        ProjectionExpression: projection(e),
        ...e.attributes(),
      },
      { abortSignal: signal },
    );
    for await (const page of pages) {
      reads.tableUnits = units(
        reads.tableUnits,
        page.ConsumedCapacity?.CapacityUnits,
      );
      yield* scanRows(page, pass);
      if (signal.aborted) return;
      if (scheduled) {
        repairCursor = page.LastEvaluatedKey;
        if (repairCursor && Date.now() >= pauseAt) return;
      }
    }
  }

  async function* queryIndex(pass: Pass) {
    const { signal, since, reads } = pass;
    const e = new Expression();
    const pages = paginateQuery(
      { client },
      {
        TableName,
        IndexName: FINISHER_INDEX,
        ReturnConsumedCapacity: "TOTAL",
        KeyConditionExpression: `${e.path("lifecycleVersion")} = ${e.value(LIFECYCLE_VERSION)}`,
        FilterExpression: candidates(e, since),
        ProjectionExpression: `${e.path("guildId")}, ${e.path("channelId_timestamp")}`,
        ...e.attributes(),
      },
      { abortSignal: signal },
    );
    const names = new Expression();
    const fields = projection(names);
    for await (const page of pages) {
      reads.indexUnits = units(
        reads.indexUnits,
        page.ConsumedCapacity?.CapacityUnits,
      );
      for (const key of page.Items ?? []) {
        if (signal.aborted) return;
        // The eventually consistent index only names keys. Never wake a
        // renderer, deliver, alarm or consider a claim from its stale state.
        const result = await client.send(
          new GetItemCommand({
            TableName,
            Key: key,
            ConsistentRead: true,
            ReturnConsumedCapacity: "TOTAL",
            ProjectionExpression: fields,
            ...names.attributes(),
          }),
          { abortSignal: signal },
        );
        reads.tableUnits = units(
          reads.tableUnits,
          result.ConsumedCapacity?.CapacityUnits,
        );
        if (signal.aborted) return;
        const row = takeCandidate(result.Item, pass);
        if (row) yield row;
      }
      if (signal.aborted) return;
    }
  }

  async function* tryIndex(pass: Pass) {
    // If discovery hits the outer deadline, the next tick repairs directly.
    const scheduled = repairAt;
    repairAt = 0;
    try {
      yield* queryIndex(pass);
      if (!pass.signal.aborted) repairAt = scheduled;
    } catch (error) {
      if (pass.signal.aborted) return;
      pass.reads.source = "fallback";
      console.warn("Meeting finisher falling back to a strong history scan", {
        reason: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  async function* scanTable(pass: Pass, startedAt: number) {
    // Schedule before awaiting I/O. Even a deadline that interrupts a page
    // must resume initial coverage at the last complete page next tick.
    repairPending = useIndex;
    repairAt = firstRepair ? 0 : startedAt + 2 * LIFECYCLE.finisherScanMs;
    try {
      yield* strongScan(pass);
    } catch (error) {
      if (pass.signal.aborted) return;
      throw error;
    }
    if (pass.signal.aborted) return;
    if (pass.reads.source === "repair" && repairCursor) return;
    firstRepair = false;
    repairCursor = undefined;
    repairPending = false;
    repairAt = startedAt + LIFECYCLE.finisherRepairMs;
  }

  return async function* scan(signal, report) {
    if (signal.aborted) return;
    const now = Date.now();
    const reads: FinisherReads = {
      source: !useIndex ? "table" : now >= repairAt ? "repair" : "index",
      indexUnits: 0,
      tableUnits: 0,
    };
    const pass = {
      signal,
      since: recordingAlarmSince(),
      reads,
      emitted: new Set<string>(),
    };
    if (reads.source === "index") yield* tryIndex(pass);
    if (signal.aborted) return;
    if (reads.source !== "index") yield* scanTable(pass, now);
    if (signal.aborted) return;
    if (repairPending) reads.repairPending = true;
    report?.(reads);
  };
}
