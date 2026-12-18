import { auditMeetingAccess } from "../../services/meetingAccessAudit";
import { meetingDeletionRefusal } from "../../utils/meetingDeletion";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { listGuildChannelsCached } from "../../services/discordCacheService";
import { isDiscordApiError } from "../../services/discordService";
import {
  listMcpMyMeetings,
  McpMeetingAccessError,
} from "../../services/mcpMeetingService";
import {
  ensureUserCanAccessMeeting,
  type MeetingAccessDecision,
} from "../../services/meetingAccessService";
import {
  resolveMeetingArtifactAccess,
  resolveServerMeetingArtifactAccess,
} from "../../services/meetingArtifactAccessService";
import { projectMeetingAudio } from "../../services/meetingAudioProjection";
import { meetingBrowseFiltersSchema } from "../../services/meetingBrowseCursor";
import { listRecentMeetingsForGuildService } from "../../services/meetingHistoryService";
import {
  buildMeetingMentionReplacer,
  createMeetingMentionReplacer,
  resolveGuildRoleNames,
  resolveMentionsInTimelineEvents,
} from "../../services/meetingMentionService";
import { resolveMeetingAttendees } from "../../services/meetingSharePayloadService";
import { buildMeetingTimelineEventsFromHistory } from "../../services/meetingTimelineService";
import { projectMeetingUpdateDelivery } from "../../services/meetingUpdateStatus";
import { fetchJsonFromS3 } from "../../services/storageService";
import { getMeetingSummaryFeedback } from "../../services/summaryFeedbackService";
import type { ChatEntry } from "../../types/chat";
import type { MeetingHistory } from "../../types/db";
import { MEETING_STATUS } from "../../types/meetingLifecycle";
import type { MeetingEvent } from "../../types/meetingTimeline";
import { myMeetingsInputFields } from "../../types/myMeetingsInput";
import type { TranscriptPayload } from "../../types/transcript";
import {
  projectMeetingCapture,
  resolveCaptureStatus,
} from "../../utils/meetingCaptureNotice";
import {
  isPersonalMeeting,
  PERSONAL_MEETING_CHANNEL_NAME,
  resolveMeetingOwnerUserId,
} from "../../utils/meetingOwnership";
import { authedProcedure, guildMemberProcedure } from "../trpc";
import { requireBotInGuild } from "./ensureBotPresence";
import {
  assertPortalMeetingAccessVersion,
  ensurePortalUserCanAccessMeeting,
  getMeetingOrThrow,
  parseChannelIdTimestamp,
} from "./meetingEditPermissions";

type MeetingSummary = Awaited<
  ReturnType<typeof listRecentMeetingsForGuildService>
>[number];

const resolveMeetingListChannelId = (meeting: MeetingSummary): string =>
  meeting.channelId ??
  parseChannelIdTimestamp(meeting.channelId_timestamp).channelId;

const resolveMeetingListChannelName = (
  meeting: MeetingSummary,
  channelMap: Map<string, string>,
  channelId: string,
): string =>
  isPersonalMeeting(meeting)
    ? PERSONAL_MEETING_CHANNEL_NAME
    : (channelMap.get(channelId) ?? channelId);

const resolveMeetingDuration = (
  meeting: Pick<
    MeetingSummary,
    "status" | "timestamp" | "duration" | "capture" | "recovery"
  >,
): number => {
  if (
    resolveCaptureStatus(meeting) === MEETING_STATUS.IN_PROGRESS ||
    (meeting.status == null &&
      meeting.duration === 0 &&
      !meeting.capture &&
      !meeting.recovery)
  ) {
    return Math.max(
      0,
      Math.floor((Date.now() - Date.parse(meeting.timestamp)) / 1000),
    );
  }
  return meeting.duration;
};

const resolveMeetingListTags = (tags: MeetingSummary["tags"]) => tags ?? [];

const resolveMeetingListNotes = (notes: MeetingSummary["notes"]) => notes ?? "";

const resolveMeetingListNotesMessageId = (messageIds: string[] | undefined) =>
  messageIds?.[0];

export const list = guildMemberProcedure
  .input(
    z.object({
      serverId: z.string(),
      limit: z.number().min(1).max(100).optional(),
      archivedOnly: z.boolean().optional(),
      includeArchived: z.boolean().optional(),
    }),
  )
  .query(async ({ ctx, input }) => {
    await requireBotInGuild(input.serverId);

    const meetings = await listRecentMeetingsForGuildService(
      input.serverId,
      input.limit ?? 25,
      {
        archivedOnly: input.archivedOnly,
        includeArchived: input.includeArchived,
        confirmCurrent: true,
      },
    );

    const accessContext = ctx.meetingAccessContext;
    const allowedMeetings: MeetingSummary[] = [];
    for (const meeting of meetings) {
      const allowed = await ensureUserCanAccessMeeting({
        purpose: "browse",
        guildId: input.serverId,
        meeting,
        userId: ctx.user.id,
        accessContext,
      });
      if (allowed === null) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Discord rate limited. Please retry.",
        });
      }
      if (allowed) {
        allowedMeetings.push(meeting);
      }
    }

    let channels: Array<{ id: string; name: string; type: number }>;
    try {
      channels = await listGuildChannelsCached(input.serverId);
    } catch (err) {
      if (isDiscordApiError(err) && err.status === 429) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Discord rate limited. Please retry.",
        });
      }
      console.warn("Unable to resolve guild channels for meeting list", err);
      channels = [];
    }
    const channelMap = new Map(channels.map(({ id, name }) => [id, name]));
    const roleNamesByGuildId = new Map([
      [input.serverId, await resolveGuildRoleNames(input.serverId)],
    ]);
    const artifactAccess = await resolveServerMeetingArtifactAccess(
      input.serverId,
    );

    return {
      meetings: allowedMeetings.map((meeting) => {
        auditMeetingAccess({
          action: "result",
          outcome: "allow",
          actor: ctx.user.id,
          guildId: input.serverId,
          resource: meeting.channelId_timestamp,
          version: meeting.accessVersion ?? 0,
        });
        const channelId = resolveMeetingListChannelId(meeting);
        const resolveMentions = buildMeetingMentionReplacer(
          meeting,
          roleNamesByGuildId,
        );
        return {
          ...projectMeetingCapture(meeting),
          status: resolveCaptureStatus(meeting),
          id: meeting.channelId_timestamp,
          meetingId: meeting.meetingId,
          channelId,
          channelName: resolveMeetingListChannelName(
            meeting,
            channelMap,
            channelId,
          ),
          ownershipScope: isPersonalMeeting(meeting) ? "personal" : "guild",
          ownerUserId: meeting.ownerUserId,
          timestamp: meeting.timestamp,
          duration: resolveMeetingDuration(meeting),
          tags: resolveMeetingListTags(meeting.tags),
          notes: resolveMentions.toText(resolveMeetingListNotes(meeting.notes)),
          meetingName: meeting.meetingName,
          summarySentence: meeting.summarySentence
            ? resolveMentions.toText(meeting.summarySentence)
            : meeting.summarySentence,
          summaryLabel: meeting.summaryLabel,
          notesChannelId: meeting.notesChannelId,
          notesMessageId: resolveMeetingListNotesMessageId(
            meeting.notesMessageIds,
          ),
          audioAvailable:
            artifactAccess.audioAccessEnabled && Boolean(meeting.audioS3Key),
          transcriptAvailable:
            artifactAccess.transcriptAccessEnabled &&
            Boolean(meeting.transcriptS3Key),
          archivedAt: meeting.archivedAt,
          archivedByUserId: meeting.archivedByUserId,
        };
      }),
    };
  });

export const myList = authedProcedure
  .input(
    z
      .object({
        browse: meetingBrowseFiltersSchema.optional(),
        ...myMeetingsInputFields,
        limit: z.number().min(1).max(100).optional(),
      })
      .refine(
        (input) =>
          !input.browse ||
          (input.mode === "accessible" && !input.serverIds?.length),
        {
          message:
            "Browse requires accessible mode and uses scope instead of serverIds.",
        },
      ),
  )
  .query(async ({ ctx, input }) => {
    try {
      return await listMcpMyMeetings({
        userId: ctx.user.id,
        browse: input.browse,
        mode: input.mode,
        range: input.range,
        limit: input.limit,
        cursor: input.cursor,
        startDate: input.startDate,
        endDate: input.endDate,
        timeZoneOffsetMinutes: input.timeZoneOffsetMinutes,
        serverIds: input.serverIds,
        tags: input.tags,
        archivedOnly: input.archivedOnly,
        includeArchived: input.includeArchived,
      });
    } catch (error) {
      if (error instanceof McpMeetingAccessError) {
        if (error.code === "rate_limited") {
          throw new TRPCError({
            code: "TOO_MANY_REQUESTS",
            message: "Discord rate limited. Please retry.",
          });
        }
        if (error.code === "bad_request") {
          throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        }
      }
      throw error;
    }
  });

async function resolveDetailChannelName(guildId: string, channelId: string) {
  try {
    const channels = await listGuildChannelsCached(guildId);
    return (
      channels.find((channel) => channel.id === channelId)?.name ?? channelId
    );
  } catch (err) {
    if (isDiscordApiError(err) && err.status === 429) {
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: "Discord rate limited. Please retry.",
      });
    }
    // If we cannot resolve names, continue with the id.
    return channelId;
  }
}

async function loadMeetingDetailContent(history: MeetingHistory) {
  const artifactAccess = await resolveMeetingArtifactAccess(history);
  const transcriptPayload =
    artifactAccess.transcriptAccessEnabled && history.transcriptS3Key
      ? await fetchJsonFromS3<TranscriptPayload>(history.transcriptS3Key)
      : undefined;
  const resolveMentions = await createMeetingMentionReplacer(history);
  const transcript = resolveMentions.toText(transcriptPayload?.text ?? "");
  const notes = resolveMentions.toMarkdown(history.notes ?? "");
  const summarySentence = history.summarySentence
    ? // The portal renders this through MarkdownBody, so it needs escaping.
      // It can also feed a title fallback, but only when both meetingName and
      // summaryLabel are absent, and summaryLabel is normalized to
      // alphanumerics so it is almost always present. Escaping the common
      // rendered path beats leaving an injection open for the rare one.
      resolveMentions.toMarkdown(history.summarySentence)
    : history.summarySentence;

  let chatEntries: ChatEntry[] | undefined;
  if (artifactAccess.transcriptAccessEnabled && history.chatS3Key) {
    chatEntries = await fetchJsonFromS3<ChatEntry[]>(history.chatS3Key);
  }
  const events: MeetingEvent[] = artifactAccess.transcriptAccessEnabled
    ? resolveMentionsInTimelineEvents(
        buildMeetingTimelineEventsFromHistory({
          history,
          transcriptPayload,
          chatEntries,
        }),
        resolveMentions.toText,
      )
    : [];

  const audio = await projectMeetingAudio(
    history,
    artifactAccess,
    resolveMentions.toText,
  );
  return { transcript, notes, summarySentence, events, audio, artifactAccess };
}

const meetingAddress = z.object({
  serverId: z.string().min(1),
  meetingId: z.string().min(1),
});
type Allowed = Extract<MeetingAccessDecision, { allowed: true }>;

function recordDetail(
  history: MeetingHistory,
  actor: string,
  via: Allowed["via"],
  withTranscript: boolean,
) {
  if (isPersonalMeeting(history)) return;
  const response = {
    actor,
    guildId: history.guildId,
    resource: history.channelId_timestamp,
    version: history.accessVersion ?? 0,
    via,
  };
  auditMeetingAccess({ ...response, action: "detail", outcome: "allow" });
  if (withTranscript)
    auditMeetingAccess({ ...response, action: "transcript", outcome: "allow" });
}

export const openLink = authedProcedure
  .input(meetingAddress)
  .query(async ({ ctx, input }) => {
    const history = await getMeetingOrThrow(input.serverId, input.meetingId);
    const access = await ensurePortalUserCanAccessMeeting({
      purpose: "direct",
      accessToken: ctx.user.accessToken,
      guildId: input.serverId,
      meeting: history,
      session: ctx.req.session,
      userId: ctx.user.id,
    });
    if (access.scope !== "meeting") return { accessScope: "server" as const };
    const {
      transcript,
      notes,
      summarySentence,
      events,
      audio,
      artifactAccess,
    } = await loadMeetingDetailContent(history);
    await assertPortalMeetingAccessVersion(history);
    recordDetail(
      history,
      ctx.user.id,
      access.via,
      Boolean(transcript || events.length),
    );
    return {
      accessScope: "meeting" as const,
      meeting: {
        ...projectMeetingCapture(history),
        title:
          history.meetingName?.trim() ||
          history.summaryLabel?.trim() ||
          "Meeting",
        timestamp: history.timestamp,
        duration: resolveMeetingDuration(history),
        tags: history.tags ?? [],
        notes,
        summarySentence,
        transcript,
        events,
        transcriptAccessEnabled: artifactAccess.transcriptAccessEnabled,
        audioUrl: audio.audioUrl,
        audioAccessEnabled: audio.audioAccessEnabled,
        attendees: resolveMeetingAttendees(history),
      },
    };
  });

export const detail = authedProcedure
  .input(meetingAddress)
  .query(async ({ ctx, input }) => {
    const history = await getMeetingOrThrow(input.serverId, input.meetingId);

    const access = await ensurePortalUserCanAccessMeeting({
      purpose: "browse",
      accessToken: ctx.user.accessToken,
      guildId: input.serverId,
      meeting: history,
      session: ctx.req.session,
      userId: ctx.user.id,
    });

    const channelId =
      history.channelId ?? parseChannelIdTimestamp(input.meetingId).channelId;

    const channelName = isPersonalMeeting(history)
      ? PERSONAL_MEETING_CHANNEL_NAME
      : await resolveDetailChannelName(input.serverId, channelId);
    const {
      transcript,
      notes,
      summarySentence,
      events,
      audio,
      artifactAccess,
    } = await loadMeetingDetailContent(history);
    const summaryFeedback = ctx.user
      ? await getMeetingSummaryFeedback({
          channelIdTimestamp: history.channelId_timestamp,
          userId: ctx.user.id,
        })
      : undefined;

    await assertPortalMeetingAccessVersion(history);
    recordDetail(
      history,
      ctx.user.id,
      access.via,
      Boolean(transcript || events.length),
    );
    return {
      meeting: {
        ...projectMeetingCapture(history),
        status: resolveCaptureStatus(history),
        id: history.channelId_timestamp,
        meetingId: history.meetingId,
        channelId,
        channelName,
        ownershipScope: isPersonalMeeting(history)
          ? ("personal" as const)
          : ("guild" as const),
        ownerUserId: history.ownerUserId,
        canManageMeetingAccess:
          access.via === "guild_owner" || access.via === "guild_administrator",
        personalShareManageable:
          isPersonalMeeting(history) &&
          resolveMeetingOwnerUserId(history) === ctx.user.id,
        timestamp: history.timestamp,
        duration: resolveMeetingDuration(history),
        tags: history.tags ?? [],
        notes,
        updateDelivery: projectMeetingUpdateDelivery(history),
        processing: history.processing,
        notesDelta: history.notesDelta,
        notesVersion: history.notesVersion ?? 1,
        meetingName: history.meetingName,
        summarySentence,
        summaryLabel: history.summaryLabel,
        notesChannelId: history.notesChannelId,
        notesMessageId: history.notesMessageIds?.[0],
        transcript,
        transcriptAccessEnabled: artifactAccess.transcriptAccessEnabled,
        ...audio,
        archivedAt: history.archivedAt,
        archivedByUserId: history.archivedByUserId,
        deleteRefusal:
          meetingDeletionRefusal(history, Math.floor(Date.now() / 1000)) ??
          null,
        summaryFeedback: summaryFeedback?.rating,
        attendees: resolveMeetingAttendees(history),
        events,
      },
    };
  });
