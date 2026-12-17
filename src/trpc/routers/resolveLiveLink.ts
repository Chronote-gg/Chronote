import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  getMeetingHistoryService,
  listRecentMeetingsForGuildService,
} from "../../services/meetingHistoryService";
import { ensureUserInGuild } from "../../services/guildAccessService";
import { authedProcedure } from "../trpc";
import { PERMISSION_REASONS } from "../permissions";
import { ensurePortalUserCanAccessMeeting } from "./meetingEditPermissions";

export const resolveLiveLink = authedProcedure
  .input(z.object({ serverId: z.string(), meetingId: z.string().max(128) }))
  .query(async ({ ctx, input, signal }) => {
    const inGuild = await ensureUserInGuild(
      ctx.user.accessToken,
      input.serverId,
      {
        userId: ctx.user.id,
        session: ctx.req.session,
      },
    );
    if (!inGuild) {
      throw new TRPCError({
        code: inGuild === null ? "TOO_MANY_REQUESTS" : "FORBIDDEN",
        message:
          inGuild === null
            ? "Discord rate limited. Please retry."
            : "Guild access required.",
        cause: {
          reason:
            inGuild === null
              ? PERMISSION_REASONS.discordRateLimited
              : PERMISSION_REASONS.guildMemberRequired,
        },
      });
    }
    const recent = await listRecentMeetingsForGuildService(
      input.serverId,
      100,
      {
        includeArchived: true,
        signal,
      },
    );
    const candidate = recent.find((row) => row.meetingId === input.meetingId);
    const history =
      candidate &&
      (await getMeetingHistoryService(
        input.serverId,
        candidate.channelId_timestamp,
        signal,
      ));
    if (
      !history ||
      history.meetingId !== input.meetingId ||
      history.status === "cancelled"
    )
      throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found" });
    await ensurePortalUserCanAccessMeeting({
      accessToken: ctx.user.accessToken,
      guildId: input.serverId,
      meeting: history,
      session: ctx.req.session,
      userId: ctx.user.id,
      purpose: "browse",
    });
    return { historyId: history.channelId_timestamp };
  });
