import { invalidateGuildAccess } from "./guildAccessWatch";
import { z } from "zod";
import { CONFIG_KEYS } from "../config/keys";
import { writeAccessOverride } from "../repositories/configOverridesRepository";
import {
  buildScopeId,
  buildScopePrefix,
  listConfigOverridesForScopePrefix,
  getConfigOverrideForScope,
  type ConfigOverrideScopeContext,
} from "./configOverridesService";
import { nowIso } from "../utils/time";

export const discordAccessId = z.string().regex(/^\d{17,20}$/);
export const accessRoles = z
  .array(discordAccessId)
  .max(250)
  .transform((ids) => [...new Set(ids)]);
const roleAudience = z.object({
  mode: z.literal("roles"),
  roleIds: accessRoles.refine((ids) => ids.length > 0),
});
export const policyRevision = z
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER - 1);
export const serverAccessSchema = z.object({
  revision: policyRevision,
  portal: z.union([
    z.object({ mode: z.enum(["all", "admins"]) }),
    roleAudience,
  ]),
  attendees: z.boolean(),
  channelAccess: z.union([
    z.object({ mode: z.enum(["off", "all"]) }),
    roleAudience,
  ]),
});
export type ServerAccessPolicy = z.infer<typeof serverAccessSchema>;

const policyKey = "meetings.access.policy";
export const channelReadersKey = "meetings.access.channel";
export function isAccessSetting(key: string) {
  return (
    key === CONFIG_KEYS.meetings.attendeeAccessEnabled ||
    key === policyKey ||
    key === channelReadersKey
  );
}

export async function readServerAccessPolicy(
  guildId: string,
): Promise<ServerAccessPolicy | null> {
  try {
    const scope = { scope: "server", guildId } as const;
    const record = await getConfigOverrideForScope(scope, policyKey, true);
    if (record) return serverAccessSchema.parse(record.value);
    const old = await getConfigOverrideForScope(
      scope,
      CONFIG_KEYS.meetings.attendeeAccessEnabled,
      true,
    );
    return {
      revision: 0,
      portal: { mode: "all" },
      attendees: old ? z.boolean().parse(old.value) : true,
      channelAccess: { mode: "off" },
    };
  } catch {
    console.warn("Server meeting access policy unavailable");
    return null;
  }
}

export async function saveAccessPolicy<T extends { revision: number }>(
  context: ConfigOverrideScopeContext,
  policy: T,
  updatedBy: string,
) {
  const next = { ...policy, revision: policy.revision + 1 };
  const written = await writeAccessOverride({
    scopeId: buildScopeId(context),
    configKey: context.scope === "channel" ? channelReadersKey : policyKey,
    value: next,
    updatedAt: nowIso(),
    updatedBy,
  });
  if (written && context.guildId) invalidateGuildAccess(context.guildId);
  return written ? next : null;
}

export function audienceMatches(
  audience: ServerAccessPolicy["portal"] | ServerAccessPolicy["channelAccess"],
  roles: readonly string[],
) {
  return (
    audience.mode === "all" ||
    (audience.mode === "roles" &&
      audience.roleIds.some((id) => roles.includes(id)))
  );
}

const voiceChannelReaders = z.object({
  revision: policyRevision,
  roleIds: accessRoles,
});
export type VoiceChannelReaders = z.infer<typeof voiceChannelReaders>;
export async function readVoiceChannelReaders(
  guildId: string,
  channelId: string,
): Promise<VoiceChannelReaders | null> {
  try {
    const record = await getConfigOverrideForScope(
      { scope: "channel", guildId, channelId },
      channelReadersKey,
      true,
    );
    return record
      ? voiceChannelReaders.parse(record.value)
      : { revision: 0, roleIds: [] };
  } catch {
    console.warn("Channel reader settings unavailable");
    return null;
  }
}

export async function listVoiceChannelReaders(guildId: string) {
  const prefix = buildScopePrefix("channel", guildId);
  const settings = await listConfigOverridesForScopePrefix(prefix);
  return settings
    .filter(
      (record) =>
        record.configKey === channelReadersKey &&
        record.scopeId.startsWith(prefix),
    )
    .map((record) => ({
      channelId: record.scopeId.slice(prefix.length),
      ...voiceChannelReaders.parse(record.value),
    }))
    .filter((entry) => entry.roleIds.length > 0);
}
