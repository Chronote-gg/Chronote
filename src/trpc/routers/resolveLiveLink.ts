import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  getMeetingHistoryService,
  listRecentMeetingsForGuildService,
} from "../../services/meetingHistoryService";
import { getMeetingUserIndexRepository } from "../../repositories/meetingUserIndexRepository";
import type { MeetingBrowseStorageCursor } from "../../types/meetingBrowse";
import { ensureUserInGuild } from "../../services/guildAccessService";
import {
  isExplicitMeetingReader,
  isRestrictedGuildMeeting,
} from "../../utils/meetingVisibility";
import { resolveGuildHistoryAuthority } from "../../services/guildHistoryAuthorityService";
import { resolveAttendeeAccessEnabled } from "../../services/attendeeAccessSetting";
import { authedProcedure } from "../trpc";
import { PERMISSION_REASONS } from "../permissions";
import { waitForAbortable } from "../../utils/waitForAbortable";
import { ensurePortalUserCanAccessMeeting } from "./meetingEditPermissions";

async function findExplicitLegacyMeeting(
  userId: string,
  serverId: string,
  meetingId: string,
  signal?: AbortSignal,
) {
  const repository = getMeetingUserIndexRepository();
  let cursor: MeetingBrowseStorageCursor | undefined;
  do {
    const page = await repository.listByPrincipalTimestampPage(userId, {
      startTimestamp: "1970-01-01T00:00:00.000Z",
      endTimestamp: "9999-12-31T23:59:59.999Z",
      limit: 100,
      cursor,
      signal,
    });
    const pointer = page.items.find(
      ({ record }) =>
        record.guildId === serverId && record.meetingId === meetingId,
    )?.record;
    if (pointer) {
      const history = await getMeetingHistoryService(
        serverId,
        pointer.channelId_timestamp,
        signal,
      );
      if (
        history?.meetingId === meetingId &&
        isExplicitMeetingReader(history, userId)
      )
        return history;
    }
    cursor = page.nextCursor;
  } while (cursor);
}

async function resolveFormerMemberLink(
  userId: string,
  serverId: string,
  meetingId: string,
  signal?: AbortSignal,
) {
  const budget = AbortSignal.timeout(1800);
  const lookupSignal = signal ? AbortSignal.any([signal, budget]) : budget;
  try {
    return await waitForAbortable(lookupSignal, () =>
      findExplicitLegacyMeeting(userId, serverId, meetingId, lookupSignal),
    );
  } catch (error) {
    if (!budget.aborted) throw error;
  }
}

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
      const explicit = await resolveFormerMemberLink(
        ctx.user.id,
        input.serverId,
        input.meetingId,
        signal,
      );
      if (explicit) return { historyId: explicit.channelId_timestamp };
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
