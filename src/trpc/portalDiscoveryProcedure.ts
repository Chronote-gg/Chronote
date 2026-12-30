import { TRPCError } from "@trpc/server";
import { listBotGuildsCached } from "../services/discordCacheService";
import { isDiscordApiError } from "../services/discordService";
import { getUserGuildsWithCache } from "../services/guildAccessService";
import { createPortalDiscovery } from "../services/portalGuildDiscovery";
import type { AuthedProfile, TrpcContext } from "./context";
import { authedProcedure } from "./trpc";

export async function getPortalCandidates(
  user: AuthedProfile,
  session: TrpcContext["req"]["session"],
) {
  try {
    const [guilds, botGuilds] = await Promise.all([
      getUserGuildsWithCache(user.accessToken ?? "", {
        userId: user.id,
        session,
      }),
      listBotGuildsCached(),
    ]);
    const ids = new Set(botGuilds.map((guild) => guild.id));
    return guilds.filter((guild) => ids.has(guild.id));
  } catch (error) {
    const limited = isDiscordApiError(error) && error.status === 429;
    throw new TRPCError({
      code: limited ? "TOO_MANY_REQUESTS" : "BAD_GATEWAY",
      message: "Could not load Discord servers. Please retry.",
    });
  }
}

export const portalDiscoveryProcedure = authedProcedure.use(({ ctx, next }) => {
  const {
    user,
    req: { session },
  } = ctx;
  const withPortalDiscovery = createPortalDiscovery(user.id, () =>
    getPortalCandidates(user, session),
  );
  return withPortalDiscovery(() => next({ ctx: { withPortalDiscovery } }));
});
