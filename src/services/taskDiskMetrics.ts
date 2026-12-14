import { z } from "zod";
import { emitTaskDiskProblem, emitTaskDiskUsage } from "../lifecycleMetrics";
import { config } from "./configService";
import { RUNTIME_AGENT_TIMEOUT_MS } from "./lifecycleTiming";

const SAMPLE_MS = 60_000;
const taskDisk = z.object({
  EphemeralStorageMetrics: z.object({
    Utilized: z.number().int().nonnegative(),
    Reserved: z.number().int().positive(),
  }),
});

// A draining worker can still hold a long recording. Sample every task,
// independently of eligibility, without holding up startup or shutdown.
export function startTaskDiskMetrics(shutdown: AbortSignal): void {
  const base = config.runtime.metadataUri.replace(/\/$/, "");
  if (!base || !process.env.METRICS_NAMESPACE || shutdown.aborted) return;

  // A new task can report a healthy disk for hours while an old task drains.
  // Measure sustained pressure and metadata gaps independently on each task.
  let highSince: number | undefined;
  let lastRead = Date.now();

  async function sample() {
    try {
      const signal = AbortSignal.any([
        shutdown,
        AbortSignal.timeout(RUNTIME_AGENT_TIMEOUT_MS),
      ]);
      const response = await fetch(`${base}/task`, { signal });
      if (!response.ok) throw new Error("ECS metadata request failed");
      const { EphemeralStorageMetrics: disk } = taskDisk.parse(
        await response.json(),
      );
      if (shutdown.aborted) return;
      lastRead = Date.now();
      emitTaskDiskUsage(disk.Utilized, disk.Reserved);
      if (disk.Utilized > 0.75 * disk.Reserved) {
        highSince ??= lastRead;
        if (lastRead - highSince >= 180 * SAMPLE_MS)
          emitTaskDiskProblem("sustained");
      } else highSince = undefined;
    } catch {
      if (shutdown.aborted) return;
      console.warn("ECS task disk reading unavailable");
      if (Date.now() - lastRead >= 5 * SAMPLE_MS) {
        highSince = undefined;
        emitTaskDiskProblem("missing");
      }
    }
  }

  void sample();
  const timer = setInterval(() => void sample(), SAMPLE_MS);
  timer.unref();
  shutdown.addEventListener("abort", () => clearInterval(timer), {
    once: true,
  });
}
