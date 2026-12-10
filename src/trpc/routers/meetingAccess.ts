import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  getDiscordRepository,
  isDiscordApiError,
} from "../../repositories/discordRepository";
import { getMeetingHistoryRepository } from "../../repositories/meetingHistoryRepository";
import {
  canManageSavedMeetingAccess,
  updateSavedMeetingAccess,
} from "../../repositories/savedMeetingAccessRepository";
import { resolveGuildHistoryAuthority } from "../../services/guildHistoryAuthorityService";
import { writeMeetingUserIndexForMeetingService } from "../../services/meetingUserIndexService";
import type { MeetingHistory } from "../../types/db";
import { isPersonalMeeting } from "../../utils/meetingOwnership";
import {
  extractDiscordUserId,
  getParticipantPreferredName,
} from "../../utils/participants";
import { authedProcedure, router } from "../trpc";
import { discordMemberOption } from "./meetingAccessMemberOption";

const discordId = z.string().regex(/^\d{17,20}$/);
const meetingInput = z.object({
  serverId: discordId,
  meetingId: z.string().min(1).max(512),
});

function recordedMembers(meeting: MeetingHistory) {
  const members = new Map(
    (meeting.participants ?? []).map((participant) => [
      participant.id,
      {
        id: participant.id,
        label:
          getParticipantPreferredName(participant, participant.id) ??
          participant.id,
        username: participant.username,
        avatarUrl: participant.avatarUrl,
      },
    ]),
  );
  for (const reference of meeting.attendees ?? []) {
    const id = extractDiscordUserId(reference);
    if (id && !members.has(id))
      members.set(id, {
        id,
        label: id,
        username: "",
        avatarUrl: undefined,
      });
  }
  return members;
}

async function getManagedMeeting(
  input: z.infer<typeof meetingInput>,
  userId: string,
) {
  const authority = await resolveGuildHistoryAuthority({
    guildId: input.serverId,
    userId,
  });
  if (authority.allowed === null) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Discord rate limited. Please retry.",
    });
  }
  if (!authority.allowed) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Server Administrator permission is required.",
    });
  }
  const meeting = await getMeetingHistoryRepository().getStrong({
    guildId: input.serverId,
    channelId_timestamp: input.meetingId,
  });
  if (
    !meeting ||
    isPersonalMeeting(meeting) ||
    meeting.guildId !== input.serverId
  ) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found." });
  }
  return meeting;
}

function permissionConflict(): never {
  throw new TRPCError({
    code: "CONFLICT",
    message: "Meeting access or delivery changed. Refresh and try again.",
  });
}

async function assertGuildMember(guildId: string, userId: string) {
  try {
    const { user } = await getDiscordRepository().getGuildMember(
      guildId,
      userId,
    );
    if (user?.id === userId && !user.bot) return;
  } catch (error) {
    if (!isDiscordApiError(error) || error.status !== 404) throw error;
  }
  throw new TRPCError({
    code: "BAD_REQUEST",
    message: "New people must be members of this Discord server.",
  });
}

async function selectedMembers(meeting: MeetingHistory) {
  const recorded = recordedMembers(meeting);
  const selected = meeting.restrictedUserIds ?? Array.from(recorded.keys());
  const options = [];
  for (let offset = 0; offset < selected.length; offset += 8) {
    options.push(
      ...(await Promise.all(
        selected.slice(offset, offset + 8).map(async (id) => {
          const snapshot = recorded.get(id);
          if (snapshot && snapshot.username) return snapshot;
          try {
            const member = await getDiscordRepository().getGuildMember(
              meeting.guildId,
              id,
            );
            return (
              discordMemberOption(meeting.guildId, member) ?? { id, label: id }
            );
          } catch {
            // Former members keep their grant. Display their stable ID if Discord has no profile.
            return { id, label: id };
          }
        }),
      )),
    );
  }
  return options;
}

export const meetingAccessRouter = router({
  state: authedProcedure.input(meetingInput).query(async ({ ctx, input }) => {
    const meeting = await getManagedMeeting(input, ctx.user.id);
    const manageable = canManageSavedMeetingAccess(meeting);
    return {
      manageable,
      restricted: meeting.restrictedUserIds !== undefined,
      version: meeting.accessVersion ?? 0,
      members: manageable ? await selectedMembers(meeting) : [],
    };
  }),

  searchMembers: authedProcedure
    .input(
      meetingInput.extend({
        query: z.string().trim().min(2).max(100),
      }),
    )
    .query(async ({ ctx, input }) => {
      const meeting = await getManagedMeeting(input, ctx.user.id);
      if (!canManageSavedMeetingAccess(meeting)) permissionConflict();
      try {
        const members = await getDiscordRepository().searchGuildMembers(
          input.serverId,
          input.query,
        );
        return {
          members: members.flatMap((member) => {
            const option = discordMemberOption(input.serverId, member);
            return option ? [option] : [];
          }),
        };
      } catch (error) {
        if (isDiscordApiError(error) && error.status === 429) {
          throw new TRPCError({
            code: "TOO_MANY_REQUESTS",
            message: "Discord rate limited. Please retry.",
          });
        }
        throw error;
      }
    }),

  update: authedProcedure
    .input(
      meetingInput.extend({
        version: z
          .number()
          .int()
          .nonnegative()
          .max(Number.MAX_SAFE_INTEGER - 1),
        restrictedUserIds: z.array(discordId).max(500).nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const meeting = await getManagedMeeting(input, ctx.user.id);
      if (
        !canManageSavedMeetingAccess(meeting) ||
        (meeting.accessVersion ?? 0) !== input.version
      )
        permissionConflict();

      const selected =
        input.restrictedUserIds === null
          ? null
          : [...new Set(input.restrictedUserIds)];
      if (selected === null && meeting.restrictedUserIds === undefined) {
        return { restricted: false, version: input.version };
      }
      if (selected) {
        const known = new Set([
          ...recordedMembers(meeting).keys(),
          ...(meeting.restrictedUserIds ?? []),
        ]);
        const added = selected.filter((id) => !known.has(id));
        for (let offset = 0; offset < added.length; offset += 8) {
          await Promise.all(
            added
              .slice(offset, offset + 8)
              .map((id) => assertGuildMember(input.serverId, id)),
          );
        }
        // Pointers never authorize reads. Prepare them before granting access, so
        // a failed index write does not commit a grant missing from My Meetings.
        await writeMeetingUserIndexForMeetingService({
          ...meeting,
          restrictedUserIds: selected,
        });
      }
      if (!(await updateSavedMeetingAccess(meeting, selected)))
        permissionConflict();
      return { restricted: selected !== null, version: input.version + 1 };
    }),
});
