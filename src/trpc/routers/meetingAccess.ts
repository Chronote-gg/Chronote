import { auditMeetingAccess } from "../../services/meetingAccessAudit";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { verifyAccessRoles } from "./serverAccess";
import {
  accessRoles,
  readServerAccessPolicy,
  readVoiceChannelReaders,
} from "../../services/serverAccessPolicy";
import {
  meetingReaderFields,
  meetingReaders,
  type MeetingReaders,
} from "../../utils/meetingVisibility";
import {
  getDiscordRepository,
  isDiscordApiError,
} from "../../repositories/discordRepository";
import { getMeetingHistoryRepository } from "../../repositories/meetingHistoryRepository";
import {
  canManageSavedMeetingAccess,
  updateSavedMeetingAccess,
  readersFromChange,
} from "../../repositories/savedMeetingAccessRepository";
import {
  previewMeetingAccess,
  resolveSummaryTextChannelId,
  resolveVoiceChannelId,
} from "../../services/meetingAccessService";
import { getGuildMemberCached } from "../../services/discordCacheService";
import { resolveGuildHistoryAuthority } from "../../services/guildHistoryAuthorityService";
import { writeMeetingUserIndexForMeetingService } from "../../services/meetingUserIndexService";
import type { MeetingHistory } from "../../types/db";
import { isPersonalMeeting } from "../../utils/meetingOwnership";
import {
  extractDiscordUserId,
  getParticipantPreferredName,
} from "../../utils/participants";
import { waitForAbortable } from "../../utils/waitForAbortable";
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

async function assertGuildMember(
  guildId: string,
  userId: string,
  signal: AbortSignal,
) {
  try {
    const { user } = await getDiscordRepository().getGuildMember(
      guildId,
      userId,
      signal,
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

const MAX_NEW_MEMBERS_PER_SAVE = 24;
const MEMBER_VERIFICATION_TIMEOUT_MS = 4_000;

async function verifyNewMembers(guildId: string, ids: string[]) {
  if (ids.length > MAX_NEW_MEMBERS_PER_SAVE)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `Add up to ${MAX_NEW_MEMBERS_PER_SAVE} new people per save.`,
    });
  const signal = AbortSignal.timeout(MEMBER_VERIFICATION_TIMEOUT_MS);
  try {
    for (let offset = 0; offset < ids.length; offset += 8) {
      signal.throwIfAborted();
      await waitForAbortable(signal, () =>
        Promise.all(
          ids
            .slice(offset, offset + 8)
            .map((id) => assertGuildMember(guildId, id, signal)),
        ),
      );
    }
  } catch (error) {
    if (signal.aborted || (isDiscordApiError(error) && error.status === 429))
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: "Discord member verification is busy. Try again shortly.",
      });
    throw error;
  }
}

const MAX_MISSING_MEMBER_PROFILES = 12;

async function readMemberProfile(guildId: string, id: string) {
  try {
    const member = await getGuildMemberCached(guildId, id);
    return discordMemberOption(guildId, member);
  } catch {
    // Preserve saved IDs for removal when Discord cannot return their profile.
    return undefined;
  }
}

async function selectedMembers(meeting: MeetingHistory) {
  const recorded = recordedMembers(meeting);
  const selected = meetingReaders(meeting).userIds;
  const missing = selected
    .filter((id) => !recorded.get(id)?.username)
    .slice(0, MAX_MISSING_MEMBER_PROFILES);
  const profiles = new Map(
    await Promise.all(
      missing.map(
        async (id) =>
          [id, await readMemberProfile(meeting.guildId, id)] as const,
      ),
    ),
  );
  return selected.map((id) => {
    const snapshot = recorded.get(id);
    return (
      profiles.get(id) ?? (snapshot?.username ? snapshot : { id, label: id })
    );
  });
}

const selectedIds = z
  .array(discordId)
  .max(500)
  .transform((ids) => [...new Set(ids)]);
const readersSchema = z.object({
  mode: z.enum(["selected", "inherit"]),
  userIds: selectedIds,
  roleIds: accessRoles,
});

async function prepareMeetingReaders(
  meeting: MeetingHistory,
  readers: MeetingReaders,
) {
  const known = new Set([
    ...recordedMembers(meeting).keys(),
    ...meetingReaders(meeting).userIds,
  ]);
  await verifyAccessRoles(meeting.guildId, readers.roleIds);
  await verifyNewMembers(
    meeting.guildId,
    readers.userIds.filter((id) => !known.has(id)),
  );
  // Index pointers only provide candidates. Prepare them before the conditional grant.
  if (readers.userIds.length)
    await writeMeetingUserIndexForMeetingService({
      ...meeting,
      ...meetingReaderFields(readers),
    });
}

export const meetingAccessRouter = router({
  state: authedProcedure
    .input(meetingInput.extend({ includeMembers: z.boolean().optional() }))
    .query(async ({ ctx, input }) => {
      const meeting = await getManagedMeeting(input, ctx.user.id);
      const manageable = canManageSavedMeetingAccess(meeting);
      const loadEditor = manageable && input.includeMembers === true;
      const voiceId = resolveVoiceChannelId(meeting);
      const [members, policy, channel] = loadEditor
        ? await Promise.all([
            selectedMembers(meeting),
            readServerAccessPolicy(meeting.guildId),
            voiceId ? readVoiceChannelReaders(meeting.guildId, voiceId) : null,
          ])
        : [[], null, null];
      return {
        manageable,
        restricted: meeting.restrictedUserIds !== undefined,
        version: meeting.accessVersion ?? 0,
        members,
        recorded: loadEditor
          ? Array.from(recordedMembers(meeting).values())
          : [],
        readers: meetingReaders(meeting),
        serverRules: {
          policy,
          channel,
          attendeeAccessEnabled: policy?.attendees ?? null,
          requiresNotesChannelAccess:
            resolveSummaryTextChannelId(meeting) !== null,
        },
      };
    }),

  preview: authedProcedure
    .input(meetingInput.extend({ userId: discordId, readers: readersSchema }))
    .query(async ({ ctx, input }) => {
      const meeting = await getManagedMeeting(input, ctx.user.id);
      if (!canManageSavedMeetingAccess(meeting)) permissionConflict();
      const actor = {
        guildId: input.serverId,
        userId: input.userId,
        accessContext: new Map(),
      };
      const [saved, draft] = await Promise.all([
        previewMeetingAccess({ ...actor, meeting }),
        previewMeetingAccess({
          ...actor,
          meeting: { ...meeting, ...meetingReaderFields(input.readers) },
        }),
      ]);
      return { saved, draft };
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
      meetingInput
        .extend({
          version: z
            .number()
            .int()
            .nonnegative()
            .max(Number.MAX_SAFE_INTEGER - 1),
          restrictedUserIds: selectedIds.nullable().optional(),
          readers: readersSchema.optional(),
        })
        .refine(
          (value) =>
            (value.readers !== undefined) !==
            (value.restrictedUserIds !== undefined),
        ),
    )
    .mutation(async ({ ctx, input }) => {
      const meeting = await getManagedMeeting(input, ctx.user.id);
      if (
        !canManageSavedMeetingAccess(meeting) ||
        (meeting.accessVersion ?? 0) !== input.version
      )
        permissionConflict();

      const previous = meetingReaders(meeting);
      // Older editors cannot represent roles or additive readers.
      if (
        !input.readers &&
        (previous.roleIds.length ||
          (previous.mode === "inherit" && previous.userIds.length))
      )
        permissionConflict();
      const change = input.readers ?? input.restrictedUserIds ?? null;
      const readers = readersFromChange(change);
      if (JSON.stringify(previous) === JSON.stringify(readers)) {
        return {
          restricted: readers.mode === "selected",
          version: input.version,
        };
      }
      await prepareMeetingReaders(meeting, readers);
      const saved = await updateSavedMeetingAccess(meeting, change);
      auditMeetingAccess({
        action: "meeting_readers",
        actor: ctx.user.id,
        resource: input.meetingId,
        guildId: input.serverId,
        version: input.version + (saved ? 1 : 0),
        before: previous,
        after: readers,
        outcome: saved ? "saved" : "conflict",
      });
      if (!saved) permissionConflict();
      return {
        restricted: readers.mode === "selected",
        version: input.version + 1,
      };
    }),
});
