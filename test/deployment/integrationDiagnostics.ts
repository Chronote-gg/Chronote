// DIAGNOSTIC ONLY, do not merge: logs long GC pauses and event-loop stalls so a
// Deployment Integration timeout can be lined up against them.
import { PerformanceObserver, constants } from "node:perf_hooks";

type LoopReading = { lagMs: number; lastStall?: { at: string; ms: number } };
const PROBE_MS = 100;
const reading: LoopReading = { lagMs: 0 };
(globalThis as { __diagLoop?: LoopReading }).__diagLoop = reading;

const gcKinds: Record<number, string> = {
  [constants.NODE_PERFORMANCE_GC_MAJOR]: "major",
  [constants.NODE_PERFORMANCE_GC_MINOR]: "minor",
  [constants.NODE_PERFORMANCE_GC_INCREMENTAL]: "incremental",
  [constants.NODE_PERFORMANCE_GC_WEAKCB]: "weakcb",
};
const observer = new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) {
    if (entry.duration < 200) continue;
    const { detail } = entry as { detail?: { kind?: number } };
    const kind = detail?.kind ?? -1;
    console.warn(
      `[diag-gc] ${new Date().toISOString()} kind=${gcKinds[kind] ?? kind} durationMs=${Math.round(entry.duration)} heapUsedMb=${Math.round(process.memoryUsage().heapUsed / 1e6)}`,
    );
  }
});
observer.observe({ entryTypes: ["gc"] });

let expected = performance.now() + PROBE_MS;
const probe = setInterval(() => {
  const now = performance.now();
  reading.lagMs = Math.max(0, Math.round(now - expected));
  expected = now + PROBE_MS;
  if (reading.lagMs < 300) return;
  reading.lastStall = { at: new Date().toISOString(), ms: reading.lagMs };
  console.warn(
    `[diag-lag] ${reading.lastStall.at} eventLoopBlockedMs=${reading.lagMs} test=${expect.getState().currentTestName ?? "-"}`,
  );
}, PROBE_MS);
probe.unref();

afterAll(() => {
  observer.disconnect();
  clearInterval(probe);
});

// Read through globalThis by wait helpers, so no test module re-imports this file.
(globalThis as { __diagLoopReading?: () => string }).__diagLoopReading = () =>
  `lagMs=${reading.lagMs} lastStall=${reading.lastStall ? `${reading.lastStall.ms}ms@${reading.lastStall.at}` : "none"}`;

export {};
