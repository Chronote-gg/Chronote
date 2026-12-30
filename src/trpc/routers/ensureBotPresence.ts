import { TRPCError } from "@trpc/server";
import { ensureBotInGuild } from "../../services/guildAccessService";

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
