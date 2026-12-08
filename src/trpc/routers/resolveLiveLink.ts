import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { listRecentMeetingsForGuildService } from "../../services/meetingHistoryService";
import { resolveAttendeeAccessEnabled } from "../../services/attendeeAccessSetting";
import { guildMemberProcedure } from "../trpc";
import { ensurePortalUserCanAccessMeeting } from "./meetingEditPermissions";

export const resolveLiveLink = guildMemberProcedure
  .input(z.object({ serverId: z.string(), meetingId: z.string().max(128) }))
  .query(async ({ ctx, input }) => {
    const recent = await listRecentMeetingsForGuildService(
      input.serverId,
      100,
      {
        includeArchived: true,
      },
    );
    const history = recent.find((row) => row.meetingId === input.meetingId);
    if (!history)
      throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found" });
    await ensurePortalUserCanAccessMeeting({
      accessToken: ctx.user.accessToken,
      guildId: input.serverId,
      meeting: history,
      session: ctx.req.session,
      userId: ctx.user.id,
      attendeeOverrideEnabled: await resolveAttendeeAccessEnabled(
        input.serverId,
      ),
    });
    return { historyId: history.channelId_timestamp };
  });
