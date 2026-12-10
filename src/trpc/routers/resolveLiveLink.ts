import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  getMeetingHistoryService,
  listRecentMeetingsForGuildService,
} from "../../services/meetingHistoryService";
import { listMeetingUserIndexForUserInRangeService } from "../../services/meetingUserIndexService";
import { ensureUserInGuild } from "../../services/guildAccessService";
import {
  isExplicitMeetingReader,
  isRestrictedGuildMeeting,
} from "../../utils/meetingVisibility";
import { resolveGuildHistoryAuthority } from "../../services/guildHistoryAuthorityService";
import { resolveAttendeeAccessEnabled } from "../../services/attendeeAccessSetting";
import { authedProcedure } from "../trpc";
import { ensurePortalUserCanAccessMeeting } from "./meetingEditPermissions";

async function findExplicitLegacyMeeting(
  userId: string,
  serverId: string,
  meetingId: string,
) {
  const pointers = await listMeetingUserIndexForUserInRangeService(
    userId,
    "1970-01-01T00:00:00.000Z",
    "9999-12-31T23:59:59.999Z",
    100,
  );
  const pointer = pointers.find(
    (row) => row.guildId === serverId && row.meetingId === meetingId,
  );
  if (!pointer) return;
  const history = await getMeetingHistoryService(
    serverId,
    pointer.channelId_timestamp,
  );
  if (
    history?.meetingId === meetingId &&
    isExplicitMeetingReader(history, userId)
  )
    return history;
}

export const resolveLiveLink = authedProcedure
  .input(z.object({ serverId: z.string(), meetingId: z.string().max(128) }))
  .query(async ({ ctx, input }) => {
    const inGuild = await ensureUserInGuild(
      ctx.user.accessToken,
      input.serverId,
      {
        userId: ctx.user.id,
        session: ctx.req.session,
      },
    );
    if (!inGuild) {
      const explicit = await findExplicitLegacyMeeting(
        ctx.user.id,
        input.serverId,
        input.meetingId,
      );
      if (explicit) return { historyId: explicit.channelId_timestamp };
      throw new TRPCError({
        code: inGuild === null ? "TOO_MANY_REQUESTS" : "FORBIDDEN",
        message:
          inGuild === null
            ? "Discord rate limited. Please retry."
            : "Guild access required.",
      });
    }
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
    if (isRestrictedGuildMeeting(history)) {
      const authority = await resolveGuildHistoryAuthority({
        guildId: input.serverId,
        userId: ctx.user.id,
      });
      if (authority.allowed) return { historyId: history.channelId_timestamp };
    }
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
