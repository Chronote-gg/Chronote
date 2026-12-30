import { readGuildPrincipal } from "./guildHistoryAuthorityService";
import {
  getGuild,
  getGuildMember,
  listGuildRoles,
  isDiscordApiError,
} from "./discordService";
import {
  listBotGuildsCached,
  listUserGuildsCached,
} from "./discordCacheService";
import type { Session, SessionData } from "express-session";
import type {
  DiscordGuild,
  DiscordGuildMember,
  DiscordRole,
} from "../repositories/types";
import {
  computeGuildBasePermissions,
  parsePermissions,
} from "./discordPermissionsCompute";

const MANAGE_GUILD = 1n << 5n;
const ADMIN = 1n << 3n;
const USER_GUILD_CACHE_TTL_MS = 60_000;
export type GuildSessionCache = (Session & Partial<SessionData>) & {
  guildIds?: string[];
  guildIdsFetchedAt?: number;
  userGuilds?: DiscordGuild[];
  userGuildsFetchedAt?: number;
};

type EnsureUserGuildOptions = {
  session?: GuildSessionCache;
  userId?: string;
};

const isCacheFresh = (fetchedAt: number | undefined, ttlMs: number) =>
  fetchedAt != null ? Date.now() - fetchedAt < ttlMs : false;

const hasManageGuildPermissions = (permissions: bigint) =>
  (permissions & MANAGE_GUILD) !== 0n || (permissions & ADMIN) !== 0n;

const getCachedGuildIds = (session?: GuildSessionCache): string[] | null => {
  if (!session) return null;
  if (
    isCacheFresh(session.guildIdsFetchedAt, USER_GUILD_CACHE_TTL_MS) &&
    session.guildIds
  ) {
    return session.guildIds;
  }
  if (isCacheFresh(session.userGuildsFetchedAt, USER_GUILD_CACHE_TTL_MS)) {
    if (!session.userGuilds) return null;
    const ids = session.userGuilds.map((guild) => guild.id);
    session.guildIds = ids;
    session.guildIdsFetchedAt = session.userGuildsFetchedAt;
    return ids;
  }
  return null;
};

const getCachedUserGuilds = (
  session?: GuildSessionCache,
): DiscordGuild[] | null => {
  if (!session) return null;
  if (!isCacheFresh(session.userGuildsFetchedAt, USER_GUILD_CACHE_TTL_MS)) {
    return null;
  }
  if (!session.userGuilds) return null;
  return session.userGuilds;
};

const storeUserGuilds = (
  session: GuildSessionCache,
  guilds: DiscordGuild[],
) => {
  session.userGuilds = guilds;
  session.userGuildsFetchedAt = Date.now();
  session.guildIds = guilds.map((guild) => guild.id);
  session.guildIdsFetchedAt = session.userGuildsFetchedAt;
};

export const getUserGuildsWithCache = async (
  accessToken: string,
  options?: EnsureUserGuildOptions,
) => {
  const cached = getCachedUserGuilds(options?.session);
  if (cached) return cached;
  const guilds = await listUserGuildsCached({
    accessToken,
    userId: options?.userId,
  });
  if (options?.session) {
    storeUserGuilds(options.session, guilds);
  }
  return guilds;
};

const computePermissionsFromRoles = (
  roles: DiscordRole[],
  member: DiscordGuildMember,
  guildId: string,
) => {
  if (member.permissions) {
    return parsePermissions(member.permissions);
  }
  return computeGuildBasePermissions(guildId, roles, member.roles ?? []);
};

// Installer callbacks carry an unsigned guild hint. Check fresh bot REST data,
// without depending on the user's OAuth guilds scope or permission caches.
export async function ensureManageGuildWithBotFresh(
  guildId: string,
  userId: string,
) {
  const [guild, roles, member] = await Promise.all([
    getGuild(guildId),
    listGuildRoles(guildId),
    getGuildMember(guildId, userId),
  ]);
  return (
    guild.owner_id === userId ||
    hasManageGuildPermissions(
      computePermissionsFromRoles(roles, member, guildId),
    )
  );
}
// OAuth guild lists can populate navigation, but privileges must be current for each operation.
export async function ensureManageGuildWithUserToken(
  userAccessToken: string | undefined,
  guildId: string,
  options?: EnsureUserGuildOptions,
): Promise<boolean | null> {
  if (!userAccessToken || !options?.userId) return false;
  const member = await readGuildPrincipal({ guildId, userId: options.userId });
  return member && member.canManage;
}

/**
 * Administrator (or guild ownership), which is strictly stronger than Manage
 * Server. Manage Server does not imply access to any particular channel, so a
 * manager who is denied a private channel must not be able to delegate reads of
 * it. Administrator reaches every channel already, so anything it delegates is
 * something the delegator could read directly.
 */
export async function ensureGuildAdministratorWithUserToken(
  userAccessToken: string | undefined,
  guildId: string,
  options?: EnsureUserGuildOptions,
): Promise<boolean | null> {
  if (!userAccessToken || !options?.userId) return false;
  const member = await readGuildPrincipal({ guildId, userId: options.userId });
  return member && Boolean(member.authority);
}

export async function ensureUserInGuild(
  userAccessToken: string | undefined,
  guildId: string,
  options?: EnsureUserGuildOptions,
): Promise<boolean | null> {
  if (!userAccessToken) return false;
  const cachedGuildIds = getCachedGuildIds(options?.session);
  if (cachedGuildIds) {
    return cachedGuildIds.includes(guildId);
  }
  try {
    const guilds = await getUserGuildsWithCache(userAccessToken, {
      session: options?.session,
      userId: options?.userId,
    });
    const ok = guilds.some((g) => g.id === guildId);
    if (!ok) {
      console.warn("ensureUserInGuild missing guild", {
        guildId,
        guildCount: guilds.length,
        sample: guilds.slice(0, 5).map((g) => g.id),
      });
    }
    return ok;
  } catch (err) {
    if (isDiscordApiError(err) && err.status === 429) {
      console.warn("ensureUserInGuild rate limited", { guildId });
      return null;
    }
    console.error("ensureUserInGuild error", err);
    return false;
  }
}

export async function ensureBotInGuild(
  guildId: string,
): Promise<boolean | null> {
  try {
    const guilds = await listBotGuildsCached();
    return guilds.some((g) => g.id === guildId);
  } catch (err) {
    if (isDiscordApiError(err) && err.status === 429) {
      console.warn("ensureBotInGuild rate limited", { guildId });
      return null;
    }
    console.error("ensureBotInGuild error", err);
    return false;
  }
}
