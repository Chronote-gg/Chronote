import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { ALL_MEETINGS } from "../types/ask";
import type { MeetingAccessContext } from "../services/guildReaderService";
import { requireGuildBrowse } from "./trpc";
import { portalDiscoveryProcedure } from "./portalDiscoveryProcedure";

// Only personal procedures can omit the server. Shared chat routes still require a guild.
export const privateAskProcedure = portalDiscoveryProcedure
  .input(z.object({ serverId: z.string().min(1).default(ALL_MEETINGS) }))
  .use(async ({ ctx, input, next }) => {
    const meetingAccessContext: MeetingAccessContext =
      input.serverId === ALL_MEETINGS
        ? new Map()
        : await requireGuildBrowse(ctx.user.id, input.serverId);
    return next({ ctx: { meetingAccessContext } });
  });

export const serverAskProcedure = privateAskProcedure.use(({ input, next }) => {
  if (input.serverId === ALL_MEETINGS)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Account chats are private.",
    });
  return next();
});
