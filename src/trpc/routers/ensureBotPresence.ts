import { TRPCError } from "@trpc/server";
import { ensureBotInGuild } from "../../services/guildAccessService";
import type { TrpcContext } from "../context";

export async function ensureBotPresence(ctx: TrpcContext, serverId: string) {
  const sessionData = ctx.req.session as typeof ctx.req.session & {
    botGuildIds?: string[];
    botGuildIdsFetchedAt?: number;
  };
  const cacheAgeMs =
    sessionData.botGuildIdsFetchedAt != null
      ? Date.now() - sessionData.botGuildIdsFetchedAt
      : Number.POSITIVE_INFINITY;
  const cacheFresh = cacheAgeMs < 5 * 60 * 1000;
  if (cacheFresh && sessionData.botGuildIds?.includes(serverId)) return;
  // Membership of one server is not an inventory. A link can also arrive
  // immediately after installing on a second server. Use the Discord cache on
  // a miss and let listEligible alone refresh the full list and its timestamp.
  await requireBotInGuild(serverId);
}

export async function requireBotInGuild(serverId: string): Promise<void> {
  const botCheck = await ensureBotInGuild(serverId);
  if (botCheck === null) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Discord rate limited. Please retry.",
    });
  }
  if (!botCheck) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Bot is not in that guild",
    });
  }
}
