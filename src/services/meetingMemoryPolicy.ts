import { randomUUID } from "node:crypto";
import { z } from "zod";
import { writeVersionedOverride } from "../repositories/configOverridesRepository";
import { captureEvent } from "./analyticsService";
import {
  buildScopeId,
  getConfigOverrideForScope,
} from "./configOverridesService";
import { config } from "./configService";

// Only the dedicated management action can rotate this generation. No
// meeting text is ever stored in the settings table or emitted to analytics.
export const MEETING_MEMORY_KEY = "context.meetingMemory";
const policySchema = z
  .object({
    epoch: z.string().uuid(),
    since: z.number().int().nonnegative(),
    enabled: z.boolean(),
  })
  .strict();
export type MemoryPolicy = z.infer<typeof policySchema>;

export async function readMemoryPolicy(guildId: string, signal?: AbortSignal) {
  const saved = await getConfigOverrideForScope(
    { scope: "server", guildId },
    MEETING_MEMORY_KEY,
    true,
    signal,
  );
  return saved ? policySchema.parse(saved.value) : undefined;
}

export async function useLegacyHistory(guildId: string, signal?: AbortSignal) {
  try {
    // Absence alone retains the old behavior. A disabled policy deliberately
    // does not silently turn the full meeting excerpts back on.
    const timeout = AbortSignal.timeout(1200);
    return !(await readMemoryPolicy(
      guildId,
      signal ? AbortSignal.any([signal, timeout]) : timeout,
    ));
  } catch {
    signal?.throwIfAborted();
    return false;
  }
}

export const memoryChangeSchema = z.object({
  action: z.enum(["enable", "disable", "reset"]),
  epoch: z.string().uuid().nullable(),
});
export async function changeMemoryPolicy(
  guildId: string,
  userId: string,
  change: z.infer<typeof memoryChangeSchema>,
) {
  const current = await readMemoryPolicy(guildId);
  if ((current?.epoch ?? null) !== change.epoch) return false;
  if (change.action === "enable" && !config.context.enableMemory) return false;
  if (change.action === "reset" && !current?.enabled) return false;
  const enabled = change.action !== "disable";
  if (change.action !== "reset" && current?.enabled === enabled) return true;
  const now = Date.now();
  const written = await writeVersionedOverride(
    {
      scopeId: buildScopeId({ scope: "server", guildId }),
      configKey: MEETING_MEMORY_KEY,
      value: {
        enabled,
        since: now,
        epoch: randomUUID(),
      } satisfies MemoryPolicy,
      updatedBy: userId,
      updatedAt: new Date(now).toISOString(),
    },
    change.epoch,
  );
  if (written)
    captureEvent("setting_changed", {
      userId,
      guildId,
      properties: {
        key: MEETING_MEMORY_KEY,
        scope: "server",
        action: change.action === "reset" ? "reset" : "set",
      },
    });
  return written;
}
