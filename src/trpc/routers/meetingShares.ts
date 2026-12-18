import { resolveMeetingArtifactAccess } from "../../services/meetingArtifactAccessService";
import { auditMeetingAccess } from "../../services/meetingAccessAudit";
import { isPersonalMeeting } from "../../utils/meetingOwnership";
import {
  resolveGuildReader,
  type GuildReader,
  type MeetingAccessContext,
} from "../../services/guildReaderService";
import { checkUserMeetingAccess } from "../../services/meetingAccessService";
import { buildRequesterTag } from "../requesterTag";
import type { MeetingShareRecord, MeetingHistory } from "../../types/db";
import { isRestrictedGuildMeeting } from "../../utils/meetingVisibility";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { CONFIG_KEYS } from "../../config/keys";
import {
  getSnapshotEnum,
  resolveConfigSnapshot,
} from "../../services/unifiedConfigService";
import { getMeetingHistoryService } from "../../services/meetingHistoryService";
import { ensureUserCanManageChannel } from "../../services/discordPermissionsService";
import { buildSharedMeetingPayloadService } from "../../services/meetingSharePayloadService";
import {
  getMeetingShareRecordByShareIdService,
  getMeetingShareStateForMeetingService,
  setMeetingShareVisibilityService,
  type MeetingShareVisibilityInput,
} from "../../services/meetingShareService";
import type { AuthedProfile, TrpcContext } from "../context";
import {
  authedProcedure,
  guildMemberProcedure,
  publicProcedure,
  router,
} from "../trpc";

type MeetingSharePolicy = "off" | "server" | "public";

const resolveMeetingSharePolicy = async (guildId: string) => {
  const snapshot = await resolveConfigSnapshot({ guildId }, { strict: true });
  const meetingSharingPolicy =
    getSnapshotEnum(snapshot, CONFIG_KEYS.meetings.sharingPolicy, [
      "off",
      "server",
      "public",
    ]) ?? "server";
  return {
    meetingSharingPolicy:
      meetingSharingPolicy === "off" ? ("off" as const) : ("server" as const),
  };
};

const ensureSharingAllowed = (
  policy: MeetingSharePolicy,
  visibility: MeetingShareVisibilityInput,
) => {
  if (visibility === "private") return;
  if (policy === "off") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Sharing is disabled for this server",
    });
  }
  if (visibility === "public") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Public sharing is disabled for this server",
    });
  }
};

const resolveMeetingChannelId = (history: {
  channelId?: string;
  channelId_timestamp: string;
}) => history.channelId ?? history.channelId_timestamp.split("#")[0] ?? "";

const setNoStoreHeaders = (ctx: {
  res: { setHeader: (key: string, value: string) => void };
}) => {
  ctx.res.setHeader("Cache-Control", "no-store");
};

async function authorizePublication(
  reader: GuildReader,
  meeting: MeetingHistory,
  userId: string,
) {
  if (reader.member.canManage || meeting.meetingCreatorId === userId) return;
  if (!meeting.meetingCreatorId)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Manage Server permission required for this meeting",
    });
  if (!meeting.isAutoRecording)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the meeting starter can share this meeting",
    });
  const channels = await reader.channels();
  const allowed =
    channels &&
    (await ensureUserCanManageChannel({
      guildId: meeting.guildId,
      channelId: resolveMeetingChannelId(meeting),
      userId,
      snapshot: {
        channels,
        roles: reader.member.roles,
        roleIds: reader.member.roleIds,
      },
    }));
  if (allowed === null)
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Discord verification unavailable. Please retry.",
    });
  if (!allowed)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Manage channel permission required",
    });
}

function unavailable(): never {
  throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found" });
}

async function requireShareableMeeting(
  guildId: string,
  meetingId: string,
  revoking = false,
) {
  const history = await getMeetingHistoryService(guildId, meetingId);
  if (!history || history.guildId !== guildId || isPersonalMeeting(history))
    unavailable();
  if (!revoking && isRestrictedGuildMeeting(history)) unavailable();
  return history;
}

async function requireCurrentShare(
  input: { serverId: string; shareId: string },
  previous?: MeetingShareRecord,
) {
  const { meetingSharingPolicy } = await resolveMeetingSharePolicy(
    input.serverId,
  );
  if (meetingSharingPolicy === "off") unavailable();
  const share = await getMeetingShareRecordByShareIdService({
    guildId: input.serverId,
    shareId: input.shareId,
  });
  if (
    !share ||
    share.guildId !== input.serverId ||
    share.visibility !== "server" ||
    (previous && previous.meetingId !== share.meetingId)
  )
    unavailable();
  const history = await requireShareableMeeting(share.guildId, share.meetingId);
  // Archived meetings are hidden from everyone but the portal detail view.
  if (history.archivedAt || history.accessVersion !== share.accessVersion)
    unavailable();
  return { share, history };
}

async function requireReadable(
  history: MeetingHistory,
  userId: string,
  accessContext: MeetingAccessContext,
) {
  const access = await checkUserMeetingAccess({
    purpose: "browse",
    guildId: history.guildId,
    userId,
    meeting: history,
    accessContext,
  });
  if (access.allowed === null)
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Discord verification unavailable. Please retry.",
    });
  if (!access.allowed)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Meeting access required",
    });
  return access;
}

async function requireShareManagement(
  ctx: TrpcContext & {
    user: AuthedProfile;
    meetingAccessContext?: MeetingAccessContext;
  },
  input: { serverId: string; meetingId: string },
  revoking = false,
) {
  const { serverId, meetingId } = input;
  const accessContext = ctx.meetingAccessContext ?? new Map();
  const reader = await resolveGuildReader(serverId, ctx.user.id, accessContext);
  if (!reader || (!reader.canBrowse && !(revoking && reader.member.canManage)))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Server permission required",
    });
  const meeting = await requireShareableMeeting(serverId, meetingId, revoking);
  if (!revoking) await requireReadable(meeting, ctx.user.id, accessContext);
  await authorizePublication(reader, meeting, ctx.user.id);
  return { guildId: serverId, meetingId, accessVersion: meeting.accessVersion };
}

const settings = guildMemberProcedure
  .input(z.object({ serverId: z.string() }))
  .query(async ({ ctx, input }) => {
    setNoStoreHeaders(ctx);
    return resolveMeetingSharePolicy(input.serverId);
  });

const getShareState = guildMemberProcedure
  .input(z.object({ serverId: z.string(), meetingId: z.string() }))
  .query(async ({ ctx, input }) => {
    setNoStoreHeaders(ctx);
    const { meetingSharingPolicy } = await resolveMeetingSharePolicy(
      input.serverId,
    );
    const meetingKey = await requireShareManagement(ctx, input);
    const state = await getMeetingShareStateForMeetingService(meetingKey);
    return { meetingSharingPolicy, state };
  });

const setVisibility = authedProcedure
  .input(
    z.object({
      serverId: z.string(),
      meetingId: z.string(),
      visibility: z.enum(["private", "server", "public"]),
      acknowledgePublic: z.boolean().optional(),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    setNoStoreHeaders(ctx);
    const { meetingSharingPolicy } = await resolveMeetingSharePolicy(
      input.serverId,
    );
    ensureSharingAllowed(meetingSharingPolicy, input.visibility);
    const meetingKey = await requireShareManagement(
      ctx,
      input,
      input.visibility === "private",
    );

    const next = await setMeetingShareVisibilityService({
      ...meetingKey,
      visibility: input.visibility,
      sharedByUserId: ctx.user.id,
      sharedByTag: buildRequesterTag(ctx.user),
    });

    auditMeetingAccess({
      action: input.visibility === "private" ? "share_revoke" : "share_create",
      actor: ctx.user.id,
      guildId: input.serverId,
      resource: input.meetingId,
      version: meetingKey.accessVersion ?? 0,
      outcome: "saved",
    });
    return { meetingSharingPolicy, state: next };
  });

const rotate = guildMemberProcedure
  .input(z.object({ serverId: z.string(), meetingId: z.string() }))
  .mutation(async ({ ctx, input }) => {
    setNoStoreHeaders(ctx);
    const { meetingSharingPolicy } = await resolveMeetingSharePolicy(
      input.serverId,
    );
    if (meetingSharingPolicy === "off") {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Sharing is disabled for this server",
      });
    }
    const meetingKey = await requireShareManagement(ctx, input);

    const current = await getMeetingShareStateForMeetingService(meetingKey);
    if (current.visibility === "private") {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Meeting is not currently shared",
      });
    }
    const effectiveVisibility = "server";
    ensureSharingAllowed(meetingSharingPolicy, effectiveVisibility);

    const next = await setMeetingShareVisibilityService({
      ...meetingKey,
      visibility: effectiveVisibility,
      sharedByUserId: ctx.user.id,
      sharedByTag: buildRequesterTag(ctx.user),
      forceRotate: true,
    });
    auditMeetingAccess({
      action: "share_rotate",
      actor: ctx.user.id,
      guildId: input.serverId,
      resource: input.meetingId,
      version: meetingKey.accessVersion ?? 0,
      outcome: "saved",
    });

    return { meetingSharingPolicy, state: next };
  });

const getSharedMeeting = guildMemberProcedure
  .input(z.object({ serverId: z.string(), shareId: z.string() }))
  .query(async ({ ctx, input }) => {
    setNoStoreHeaders(ctx);
    const { share, history } = await requireCurrentShare(input);
    await requireReadable(history, ctx.user.id, ctx.meetingAccessContext);
    const payload = await buildSharedMeetingPayloadService(history);
    const current = await requireCurrentShare(input, share);
    const access = await requireReadable(
      current.history,
      ctx.user.id,
      new Map(),
    );
    const accessNow = await resolveMeetingArtifactAccess(current.history);
    const meeting = accessNow.transcriptAccessEnabled
      ? payload.meeting
      : {
          ...payload.meeting,
          transcript: "",
          events: [],
          transcriptAccessEnabled: false,
        };
    const response = {
      actor: ctx.user.id,
      guildId: input.serverId,
      resource: share.meetingId,
      version: share.accessVersion ?? 0,
      outcome: "allow",
      via: access.via,
    } as const;
    auditMeetingAccess({ ...response, action: "share_open" });
    if (meeting.transcript || meeting.events.length)
      auditMeetingAccess({ ...response, action: "share_transcript" });
    return {
      meeting,
      share: {
        shareId: share.shareId,
        visibility: share.visibility,
        sharedAt: share.sharedAt,
        sharedByTag: share.sharedByTag,
      },
    };
  });

// Older clients try anonymous lookup before using the signed-in route.
const getPublicMeeting = publicProcedure
  .input(z.object({ serverId: z.string(), shareId: z.string() }))
  .query(({ ctx }) => {
    setNoStoreHeaders(ctx);
    return unavailable();
  });

export const meetingSharesRouter = router({
  settings,
  getShareState,
  setVisibility,
  rotate,
  getSharedMeeting,
  getPublicMeeting,
});
