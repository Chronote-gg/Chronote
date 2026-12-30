import {
  getGuild,
  getGuildMember,
  isDiscordApiError,
  listGuildRoles,
} from "./discordService";
import { computeGuildBasePermissions } from "./discordPermissionsCompute";

export type GuildHistoryAuthorityDecision =
  | { allowed: true; via: "guild_owner" | "guild_administrator" }
  | { allowed: false }
  | { allowed: null };

export type GuildPrincipal = {
  authority: "guild_owner" | "guild_administrator" | null;
  canManage: boolean;
  roleIds: string[];
  roles: Awaited<ReturnType<typeof listGuildRoles>>;
  bot: boolean;
};

function verifiedPermissions(
  guildId: string,
  roles: Awaited<ReturnType<typeof listGuildRoles>>,
  assigned: string[],
) {
  const known = new Set(
    roles
      .filter((role) => /^\d+$/.test(role.permissions))
      .map((role) => role.id),
  );
  if (![guildId, ...assigned].every((id) => known.has(id))) return null;
  return computeGuildBasePermissions(guildId, roles, assigned);
}

function memberPermissions(permissions: bigint, bot: boolean) {
  const admin = !bot && (permissions & (1n << 3n)) !== 0n;
  const authority: GuildPrincipal["authority"] = admin
    ? "guild_administrator"
    : null;
  return {
    authority,
    canManage: admin || (!bot && (permissions & (1n << 5n)) !== 0n),
  };
}

async function lookupMember(guildId: string, userId: string) {
  try {
    return await getGuildMember(guildId, userId);
  } catch (error) {
    // A missing member in a verified guild is distinct from an unavailable guild or role list.
    if (isDiscordApiError(error) && error.status === 404) return false;
    throw error;
  }
}
export async function readGuildPrincipal({
  guildId,
  userId,
}: {
  guildId: string;
  userId: string;
}): Promise<GuildPrincipal | false | null> {
  try {
    const [guild, member] = await Promise.all([
      getGuild(guildId),
      lookupMember(guildId, userId),
    ]);
    if (guild.id !== guildId || !guild.owner_id) return null;
    if (member === false) return false;
    if (member.user?.id !== userId || !Array.isArray(member.roles)) return null;
    const bot = member.user.bot === true;
    if (!bot && guild.owner_id === userId) {
      return {
        authority: "guild_owner",
        canManage: true,
        roleIds: member.roles,
        roles: [],
        bot,
      };
    }
    const roles = guild.roles ?? (await listGuildRoles(guildId));
    const permissions = verifiedPermissions(guildId, roles, member.roles);
    if (permissions === null) return null;
    return {
      ...memberPermissions(permissions, bot),
      roles,
      roleIds: member.roles.filter((id) => id !== guildId),
      bot,
    };
  } catch {
    return null;
  }
}

export async function resolveGuildHistoryAuthority(options: {
  guildId: string;
  userId: string;
}): Promise<GuildHistoryAuthorityDecision> {
  const member = await readGuildPrincipal(options);
  if (member === null) return { allowed: null };
  return member && member.authority
    ? { allowed: true, via: member.authority }
    : { allowed: false };
}
