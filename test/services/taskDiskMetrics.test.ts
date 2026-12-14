/** @jest-environment node */
import { config } from "../../src/services/configService";
import { RUNTIME_AGENT_TIMEOUT_MS } from "../../src/services/lifecycleTiming";
import { startTaskDiskMetrics } from "../../src/services/taskDiskMetrics";
import { captureMetricLines } from "../helpers/metricLines";

const written = captureMetricLines();
const originalUri = config.runtime.metadataUri;
const uri = "http://metadata.test/v4/task-id";
const reading = (Utilized: number, Reserved: number) =>
  Response.json({
    TaskARN: "synthetic-private-field",
    EphemeralStorageMetrics: { Utilized, Reserved },
  });

beforeEach(() => {
  jest.useFakeTimers();
  config.runtime.metadataUri = uri + "/";
});

afterEach(() => {
  config.runtime.metadataUri = originalUri;
  jest.useRealTimers();
});

test("each sample uses that task's actual capacity and one dimensionless series", async () => {
  const request = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(reading(46_080, 61_440))
    .mockResolvedValueOnce(reading(38_912, 40_960));
  const shutdown = new AbortController();
  startTaskDiskMetrics(shutdown.signal);
  await jest.advanceTimersByTimeAsync(0);
  expect(request).toHaveBeenCalledWith(uri + "/task", {
    signal: expect.any(AbortSignal),
  });
  expect(JSON.parse(written[0])).toEqual({
    _aws: {
      Timestamp: expect.any(Number),
      CloudWatchMetrics: [
        {
          Namespace: "meeting-notes-test/Lifecycle",
          Dimensions: [[]],
          Metrics: [{ Name: "TaskDiskUsedPercent", Unit: "Percent" }],
        },
      ],
    },
    TaskDiskUsedPercent: 75,
    usedMiB: 46_080,
    reservedMiB: 61_440,
  });
  await jest.advanceTimersByTimeAsync(60_000);
  expect(JSON.parse(written[1]).TaskDiskUsedPercent).toBe(95);
  shutdown.abort();
  await jest.advanceTimersByTimeAsync(120_000);
  expect(request).toHaveBeenCalledTimes(2);
});

test("invalid or failed reads produce gaps, then sampling recovers", async () => {
  const warning = jest.spyOn(console, "warn").mockImplementation(() => {});
  jest
    .spyOn(globalThis, "fetch")
    .mockRejectedValueOnce(new Error("synthetic-private-field"))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(reading(4, 0))
    .mockResolvedValueOnce(reading(-1, 10))
    .mockResolvedValueOnce(reading(0, 20_480));
  startTaskDiskMetrics(new AbortController().signal);
  await jest.advanceTimersByTimeAsync(240_000);
  expect(written).toHaveLength(0);
  expect(warning).toHaveBeenCalledTimes(5);
  expect(JSON.stringify(warning.mock.calls)).not.toContain(
    "synthetic-private-field",
  );
  await jest.advanceTimersByTimeAsync(60_000);
  expect(JSON.parse(written[0]).TaskDiskUsedPercent).toBe(0);
});

test("a hung request is bounded and shutdown cancels the next request", async () => {
  const deadline = new AbortController();
  const timeout = jest
    .spyOn(AbortSignal, "timeout")
    .mockReturnValueOnce(deadline.signal);
  const warning = jest.spyOn(console, "warn").mockImplementation(() => {});
  const request = jest.spyOn(globalThis, "fetch").mockImplementation(
    (_url, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () =>
          reject(new Error("aborted")),
        );
      }),
  );
  const shutdown = new AbortController();
  startTaskDiskMetrics(shutdown.signal);
  expect(timeout).toHaveBeenCalledWith(RUNTIME_AGENT_TIMEOUT_MS);
  deadline.abort();
  await jest.advanceTimersByTimeAsync(60_000);
  expect(request).toHaveBeenCalledTimes(2);
  shutdown.abort();
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
  await jest.advanceTimersByTimeAsync(60_000);
  expect(warning).toHaveBeenCalledTimes(1);
  expect(written).toHaveLength(0);
});

const problems = () =>
  written
    .map((line) => JSON.parse(line))
    .filter((line) => line.TaskDiskProblem);

test("a healthy replacement cannot hide sustained pressure on the draining worker", async () => {
  let used = 76;
  jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) =>
      reading(String(url) === uri + "/task" ? used : 10, 100),
    );
  const shutdown = new AbortController();
  startTaskDiskMetrics(shutdown.signal);
  config.runtime.metadataUri = "http://metadata.test/v4/replacement";
  startTaskDiskMetrics(shutdown.signal);

  await jest.advanceTimersByTimeAsync(179 * 60_000);
  expect(problems()).toHaveLength(0);
  await jest.advanceTimersByTimeAsync(60_000);
  expect(problems()).toEqual([
    expect.objectContaining({
      TaskDiskProblem: 1,
      reason: "sustained",
    }),
  ]);
  expect(problems()[0]._aws.CloudWatchMetrics).toEqual([
    {
      Namespace: "meeting-notes-test/Lifecycle",
      Dimensions: [[]],
      Metrics: [{ Name: "TaskDiskProblem", Unit: "Count" }],
    },
  ]);
  used = 75;
  await jest.advanceTimersByTimeAsync(60_000);
  used = 90;
  await jest.advanceTimersByTimeAsync(60_000);
  expect(problems()).toHaveLength(1);
  shutdown.abort();
});

test("one worker's metadata failure is visible even when another keeps reporting", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  let fail = true;
  jest.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (fail && String(url) === uri + "/task") throw new Error("unavailable");
    return reading(1, 100);
  });
  const shutdown = new AbortController();
  startTaskDiskMetrics(shutdown.signal);
  config.runtime.metadataUri = "http://metadata.test/v4/replacement";
  startTaskDiskMetrics(shutdown.signal);

  await jest.advanceTimersByTimeAsync(5 * 60_000);
  expect(problems()).toEqual([
    expect.objectContaining({ TaskDiskProblem: 1, reason: "missing" }),
  ]);
  fail = false;
  await jest.advanceTimersByTimeAsync(60_000);
  fail = true;
  await jest.advanceTimersByTimeAsync(4 * 60_000);
  expect(problems()).toHaveLength(1);
  shutdown.abort();
});

test("local, unconfigured and stopped workers never poll", () => {
  const request = jest.spyOn(globalThis, "fetch");
  startTaskDiskMetrics(AbortSignal.abort());
  config.runtime.metadataUri = "";
  startTaskDiskMetrics(new AbortController().signal);
  config.runtime.metadataUri = uri;
  delete process.env.METRICS_NAMESPACE;
  startTaskDiskMetrics(new AbortController().signal);
  expect(request).not.toHaveBeenCalled();
});
