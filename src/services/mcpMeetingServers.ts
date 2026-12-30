import type { MeetingAccessContext } from "./guildReaderService";
import { resolvePortalMemberships } from "./portalAudienceService";
import { portalCandidates } from "./portalGuildDiscovery";
import type { McpTokenRestriction } from "../types/mcpOAuth";
import { buildCacheKey, cache, withCache } from "./cacheService";
import { config } from "./configService";
import {
  getGuildMemberCached,
  listBotGuildsCached,
} from "./discordCacheService";
import { isDiscordApiError } from "./discordService";
import { McpMeetingAccessError } from "./mcpMeetingErrors";
const MCP_SERVER_MEMBERSHIP_BATCH_SIZE = 5;

const resolveMcpServerMembership = async (
  guild: { id: string; name: string; icon?: string | null },
  userId: string,
) => {
  try {
    await getGuildMemberCached(guild.id, userId);
    return { guild, allowed: true };
  } catch (error) {
    if (isDiscordApiError(error) && error.status === 429) {
      throw new McpMeetingAccessError(
        "Discord rate limited. Please retry.",
        "rate_limited",
      );
    }
    if (isDiscordApiError(error) && [403, 404].includes(error.status))
      return { guild, allowed: false };
    throw error;
  }
};

async function listMcpServersForUserUncached(userId: string) {
  const guilds = await listBotGuildsCached();
  const memberships: Array<
    Awaited<ReturnType<typeof resolveMcpServerMembership>>
  > = [];
  for (
    let index = 0;
    index < guilds.length;
    index += MCP_SERVER_MEMBERSHIP_BATCH_SIZE
  ) {
    memberships.push(
      ...(await Promise.all(
        guilds
          .slice(index, index + MCP_SERVER_MEMBERSHIP_BATCH_SIZE)
          .map((guild) => resolveMcpServerMembership(guild, userId)),
      )),
    );
  }
  return memberships
    .filter((entry) => entry.allowed)
    .map(({ guild }) => ({ id: guild.id, name: guild.name, icon: guild.icon }));
}

const cachedMcpServersForUser = cache.define(
  "mcpServersForUser",
  {
    ttl: config.cache.discord.membersTtlSeconds,
    serialize: ({ userId }: { userId: string }) =>
      buildCacheKey(`mcp:serversForUser:${userId}`),
  },
  async ({ userId }: { userId: string }) =>
    listMcpServersForUserUncached(userId),
).mcpServersForUser;

const shouldFallbackMcpServerCache = (error: unknown) =>
  !(error instanceof McpMeetingAccessError);

type McpActor = { userId: string; restriction?: McpTokenRestriction };

async function serverCandidates({ userId, restriction }: McpActor) {
  // Restricted tokens must not trigger a cross-server membership scan.
  if (restriction)
    return (await listBotGuildsCached()).filter(
      (guild) => guild.id === restriction.guildId,
    );
  const portal = portalCandidates(userId);
  if (portal) return portal;
  return withCache(
    "listMcpServersForUser",
    () => cachedMcpServersForUser({ userId }),
    () => listMcpServersForUserUncached(userId),
    shouldFallbackMcpServerCache,
  );
}

export async function resolveMcpServerAccess(
  input: McpActor & { selectedGuildId?: string },
  context?: MeetingAccessContext,
) {
  const candidates = await serverCandidates(input);
  // Narrow only the intersection supplied by Discord. A filter never grants access.
  const memberships = await resolvePortalMemberships(
    input.selectedGuildId
      ? candidates.filter((guild) => guild.id === input.selectedGuildId)
      : candidates,
    input.userId,
    context,
  );
  return {
    servers: memberships
      .filter((member) => member.canBrowse)
      .map(({ id, name, icon }) => ({ id, name, icon })),
    sharedGuildIds: input.restriction
      ? []
      : memberships.map((member) => member.id),
  };
}

export async function listMcpServersForToken(
  input: McpActor,
  context?: MeetingAccessContext,
) {
  return (await resolveMcpServerAccess(input, context)).servers;
}

export function listMcpServersForUser(
  userId: string,
  context?: MeetingAccessContext,
) {
  return listMcpServersForToken({ userId }, context);
}
