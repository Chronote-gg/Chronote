// DIAGNOSTIC ONLY, do not merge: logs long GC pauses and event-loop stalls so a
// Deployment Integration timeout can be lined up against them.
//
// Every line goes straight to process.stderr, past console capture and console mocks.
// The probe uses node:perf_hooks and node:timers, captured at load: Jest fake timers
// replace the environment global's performance, Date and setInterval properties, never
// these core module objects, so a suite that fakes time cannot fake the probe's clock.
import { PerformanceObserver, constants, performance } from "node:perf_hooks";
import { setInterval as realSetInterval } from "node:timers";

const RealDate = Date;
const iso = () =>
  new RealDate(performance.timeOrigin + performance.now()).toISOString();
const write = (line: string) => process.stderr.write(`${line}\n`);
const testName = () => {
  try {
    return expect.getState().currentTestName ?? "-";
  } catch {
    return "-";
  }
};

type LoopReading = { lagMs: number; lastStall?: { at: string; ms: number } };
const PROBE_MS = 100;
const reading: LoopReading = { lagMs: 0 };
(globalThis as { __diagLoop?: LoopReading }).__diagLoop = reading;

// Written by test/deployment/diagTransformer.cjs in the outer realm onto the real
// perf_hooks performance object, the one object both realms share.
type TransformStats = { totalMs: number; count: number };
const transformStats = (): TransformStats =>
  (performance as unknown as { __diagTransform?: TransformStats })
    .__diagTransform ?? { totalMs: 0, count: 0 };

// Module loads in flight or recently finished, so a stall can be attributed to them.
type Load = { name: string; start: number; end?: number };
const loads: Load[] = [];
async function timedLoad<T>(name: string, work: () => Promise<T>): Promise<T> {
  const load: Load = { name, start: performance.now() };
  loads.push(load);
  if (loads.length > 50) loads.shift();
  const before = transformStats().totalMs;
  try {
    return await work();
  } finally {
    load.end = performance.now();
    const ms = Math.round(load.end - load.start);
    if (ms >= 200)
      write(
        `[diag-load] ${iso()} what=${name} ms=${ms} transformMs=${Math.round(transformStats().totalMs - before)} test=${testName()}`,
      );
  }
}
(
  globalThis as {
    __diagTimedLoad?: <T>(name: string, work: () => Promise<T>) => Promise<T>;
  }
).__diagTimedLoad = timedLoad;

const gcKinds: Record<number, string> = {
  [constants.NODE_PERFORMANCE_GC_MAJOR]: "major",
  [constants.NODE_PERFORMANCE_GC_MINOR]: "minor",
  [constants.NODE_PERFORMANCE_GC_INCREMENTAL]: "incremental",
  [constants.NODE_PERFORMANCE_GC_WEAKCB]: "weakcb",
};
let gcMsSinceTick = 0;
const observer = new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) {
    gcMsSinceTick += entry.duration;
    if (entry.duration < 200) continue;
    const { detail } = entry as { detail?: { kind?: number } };
    const kind = detail?.kind ?? -1;
    write(
      `[diag-gc] ${iso()} kind=${gcKinds[kind] ?? kind} durationMs=${Math.round(entry.duration)} heapUsedMb=${Math.round(process.memoryUsage().heapUsed / 1e6)} test=${testName()}`,
    );
  }
});
observer.observe({ entryTypes: ["gc"] });

let expected = performance.now() + PROBE_MS;
let transformAtTick = transformStats().totalMs;
const probe = realSetInterval(() => {
  const now = performance.now();
  reading.lagMs = Math.max(0, Math.round(now - expected));
  expected = now + PROBE_MS;
  const transformTotal = transformStats().totalMs;
  const transformMs = Math.round(transformTotal - transformAtTick);
  transformAtTick = transformTotal;
  // GC entries arrive asynchronously, so this is GC reported since the previous tick.
  const gcMs = Math.round(gcMsSinceTick);
  gcMsSinceTick = 0;
  if (reading.lagMs < 300) return;
  reading.lastStall = { at: iso(), ms: reading.lagMs };
  const windowStart = now - reading.lagMs - PROBE_MS;
  const overlapping = loads
    .filter((load) => (load.end ?? now) >= windowStart)
    .map((load) => `${load.name}${load.end === undefined ? "(open)" : ""}`);
  write(
    `[diag-lag] ${reading.lastStall.at} eventLoopBlockedMs=${reading.lagMs} transformMs=${transformMs} gcMs=${gcMs} loads=${overlapping.join("|") || "none"} heapUsedMb=${Math.round(process.memoryUsage().heapUsed / 1e6)} test=${testName()}`,
  );
}, PROBE_MS);
probe.unref();

afterAll(() => {
  observer.disconnect();
  clearInterval(probe);
  const stats = transformStats();
  write(
    `[diag-transform-total] ${iso()} file=${expect.getState().testPath ?? "-"} cumulativeMs=${Math.round(stats.totalMs)} cumulativeFiles=${stats.count}`,
  );
});

// Read through globalThis by wait helpers, so no test module re-imports this file.
(globalThis as { __diagLoopReading?: () => string }).__diagLoopReading = () =>
  `lagMs=${reading.lagMs} lastStall=${reading.lastStall ? `${reading.lastStall.ms}ms@${reading.lastStall.at}` : "none"}`;

export {};
