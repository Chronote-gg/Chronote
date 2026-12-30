import { TRPCError } from "@trpc/server";
import { listBotGuildsCached } from "../services/discordCacheService";
import { isDiscordApiError } from "../services/discordService";
import { getUserGuildsWithCache } from "../services/guildAccessService";
import { createPortalDiscovery } from "../services/portalGuildDiscovery";
import type { AuthedProfile, TrpcContext } from "./context";
import { PERMISSION_REASONS } from "./permissions";
import { authedProcedure } from "./trpc";

function failDiscovery(source: "user" | "bot", error: unknown): never {
  const status = isDiscordApiError(error) ? error.status : undefined;
  if (source === "user" && (status === 401 || status === 403)) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Sign in again to load your Discord servers.",
      cause: { reason: PERMISSION_REASONS.discordGrantRequired },
    });
  }
  throw new TRPCError({
    code: status === 429 ? "TOO_MANY_REQUESTS" : "BAD_GATEWAY",
    message: "Could not load Discord servers. Please retry.",
  });
}

export async function getPortalCandidates(
  user: Pick<AuthedProfile, "id" | "accessToken">,
  session?: TrpcContext["req"]["session"],
) {
  const [guilds, botGuilds] = await Promise.all([
    getUserGuildsWithCache(user.accessToken ?? "", {
      userId: user.id,
      session,
    }).catch((error: unknown) => failDiscovery("user", error)),
    listBotGuildsCached().catch((error: unknown) =>
      failDiscovery("bot", error),
    ),
  ]);
  const ids = new Set(botGuilds.map((guild) => guild.id));
  return guilds.filter((guild) => ids.has(guild.id));
}

export const portalDiscoveryProcedure = authedProcedure.use(({ ctx, next }) => {
  // Deferred tools can outlive the HTTP response. Keep the session out of their scope.
  const { id, accessToken } = ctx.user;
  const withPortalDiscovery = createPortalDiscovery(id, () =>
    getPortalCandidates({ id, accessToken }),
  );
  return withPortalDiscovery(() => next({ ctx: { withPortalDiscovery } }));
});
