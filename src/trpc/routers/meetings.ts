import { projectMeetingAudio } from "../../services/meetingAudioProjection";
import { saveMeetingArchive } from "./meetingArchiveAction";
import { suggestCorrection, applyCorrection } from "./meetingCorrections";
import { meetingBrowseFiltersSchema } from "../../services/meetingBrowseCursor";
import { updateMeeting } from "../../services/meetingUpdateService";
import { projectMeetingUpdateDelivery } from "../../services/meetingUpdateStatus";
import { myMeetingsInputFields } from "../../types/myMeetingsInput";
import { requireBotInGuild } from "./ensureBotPresence";
import { firstMeeting } from "./firstMeeting";
import { resolveLiveLink } from "./resolveLiveLink";

import { TRPCError } from "@trpc/server";
import type { AuthedProfile, TrpcContext } from "../context";
import quillDeltaToMarkdownModule from "quill-delta-to-markdown";
import { z } from "zod";
import { listGuildChannelsCached } from "../../services/discordCacheService";
import { isDiscordApiError } from "../../services/discordService";
import {
  ensureManageGuildWithUserToken,
  type GuildSessionCache,
} from "../../services/guildAccessService";
import {
  listMcpMyMeetings,
  McpMeetingAccessError,
} from "../../services/mcpMeetingService";
import {
  listRecentMeetingsForGuildService,
  updateMeetingAccessGrantsService,
} from "../../services/meetingHistoryService";
import {
  MEETING_NAME_REQUIREMENTS,
  normalizeMeetingName,
  resolveUniqueMeetingName,
} from "../../services/meetingNameService";
import { buildMeetingTimelineEventsFromHistory } from "../../services/meetingTimelineService";
import { fetchJsonFromS3 } from "../../services/storageService";
import { getMeetingSummaryFeedback } from "../../services/summaryFeedbackService";
import {
  projectMeetingCapture,
  resolveCaptureStatus,
} from "../../utils/meetingCaptureNotice";
import type { ChatEntry } from "../../types/chat";
import type { MeetingHistory } from "../../types/db";
import { personalTargets } from "../../types/personalMeetingShares";
import {
  ensurePersonalMeetingOwner,
  buildPersonalAccessGrants,
} from "../../services/personalMeetingShares";
import type { MeetingEvent } from "../../types/meetingTimeline";
import { MEETING_STATUS } from "../../types/meetingLifecycle";
import type { TranscriptPayload } from "../../types/transcript";
import { resolveAttendeeAccessEnabled } from "../../services/attendeeAccessSetting";
import {
  ensureUserCanAccessMeeting,
  type MeetingAccessContext,
} from "../../services/meetingAccessService";
import {
  resolveMeetingArtifactAccess,
  resolveServerMeetingArtifactAccess,
} from "../../services/meetingArtifactAccessService";
import {
  buildMeetingMentionReplacer,
  createMeetingMentionReplacer,
  resolveGuildRoleNames,
  resolveMentionsInTimelineEvents,
} from "../../services/meetingMentionService";
import { resolveMeetingAttendees } from "../../services/meetingSharePayloadService";
import {
  buildImportedMeetingNotes,
  normalizeImportedNotes,
  normalizeImportedNotesSource,
  NOTES_EDITOR_MARKDOWN_BYTE_LIMIT,
} from "../../utils/importedNotes";
import { importNotesSourceFields } from "../../utils/importedNotesSchema";
import {
  isPersonalMeeting,
  PERSONAL_MEETING_CHANNEL_NAME,
  resolveMeetingOwnerUserId,
} from "../../utils/meetingOwnership";
import {
  authedProcedure,
  correctionProcedure,
  guildMemberProcedure,
  router,
} from "../trpc";
import {
  ensurePortalUserCanAccessMeeting,
  ensurePortalUserCanEditMeetingNotes,
  portalMeetingEditTarget,
  parseChannelIdTimestamp,
  getMeetingOrThrow,
} from "./meetingEditPermissions";

// DynamoDB item size is capped at 400KB. Notes are also versioned in MeetingHistory,
// so we keep portal-edited notes bounded to avoid update failures.
const NOTES_EDITOR_DELTA_JSON_BYTE_LIMIT = 80_000;

const safeJsonStringifyByteLength = (value: unknown): number | null => {
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  } catch {
    return null;
  }
};

const utf8ByteLength = (value: string): number =>
  Buffer.byteLength(value, "utf8");

const extractQuillDeltaOps = (delta: unknown): unknown[] | null => {
  if (Array.isArray(delta)) return delta;
  if (delta && typeof delta === "object") {
    const maybeOps = (delta as { ops?: unknown }).ops;
    if (Array.isArray(maybeOps)) return maybeOps;
  }
  return null;
};

const quillDeltaToMarkdown = (delta: unknown): string => {
  const ops = extractQuillDeltaOps(delta);
  if (!ops) {
    throw new Error("Invalid quill delta format");
  }
  const markdown = quillDeltaToMarkdownModule.deltaToMarkdown(ops);
  if (typeof markdown !== "string") {
    throw new Error("deltaToMarkdown returned non-string");
  }
  return markdown.trim();
};

const ensurePortalUserCanManageMeetingMetadata = async (params: {
  accessToken?: string;
  guildId: string;
  meeting: MeetingHistory;
  session?: GuildSessionCache;
  userId: string;
}) => {
  if (isPersonalMeeting(params.meeting)) {
    if (resolveMeetingOwnerUserId(params.meeting) === params.userId) {
      return;
    }
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the meeting owner can manage this meeting.",
    });
  }

  const allowed = await ensureManageGuildWithUserToken(
    params.accessToken,
    params.guildId,
    { session: params.session, userId: params.userId },
  );
  if (allowed === null) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Discord rate limited. Please retry.",
    });
  }
  if (!allowed) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Manage Server permission required for this meeting.",
    });
  }
};

type MeetingAddress = { serverId: string; meetingId: string };
type PortalMember = TrpcContext & { user: AuthedProfile };
async function requireNotesEditor(
  ctx: PortalMember,
  input: MeetingAddress,
  action: "edit" | "import",
) {
  const history = await getMeetingOrThrow(input.serverId, input.meetingId);

  const channelId =
    history.channelId ?? parseChannelIdTimestamp(input.meetingId).channelId;
  await ensurePortalUserCanEditMeetingNotes({
    accessToken: ctx.user.accessToken,
    guildId: input.serverId,
    meeting: history,
    channelId,
    session: ctx.req.session,
    userId: ctx.user.id,
    forbiddenMessage: `Only the meeting starter can ${action} notes for this meeting.`,
  });
  return history;
}

async function requireMetadataEditor(ctx: PortalMember, input: MeetingAddress) {
  const history = await getMeetingOrThrow(input.serverId, input.meetingId);
  await ensurePortalUserCanManageMeetingMetadata({
    accessToken: ctx.user.accessToken,
    guildId: input.serverId,
    meeting: history,
    session: ctx.req.session,
    userId: ctx.user.id,
  });
  return history;
}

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

const list = guildMemberProcedure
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

    const attendeeOverrideEnabled = await resolveAttendeeAccessEnabled(
      input.serverId,
    );

    const accessContext: MeetingAccessContext = new Map();
    const allowedMeetings = [] as typeof meetings;
    for (const meeting of meetings) {
      const allowed = await ensureUserCanAccessMeeting({
        guildId: input.serverId,
        meeting,
        userId: ctx.user.id,
        attendeeOverrideEnabled,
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

const myList = authedProcedure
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

const detail = authedProcedure
  .input(
    z.object({
      serverId: z.string(),
      meetingId: z.string(),
    }),
  )
  .query(async ({ ctx, input }) => {
    const history = await getMeetingOrThrow(input.serverId, input.meetingId);

    const attendeeOverrideEnabled = isPersonalMeeting(history)
      ? true
      : await resolveAttendeeAccessEnabled(input.serverId);

    await ensurePortalUserCanAccessMeeting({
      accessToken: ctx.user.accessToken,
      guildId: input.serverId,
      meeting: history,
      session: ctx.req.session,
      userId: ctx.user.id,
      attendeeOverrideEnabled,
    });

    const channelId =
      history.channelId ?? parseChannelIdTimestamp(input.meetingId).channelId;

    let channelName: string;
    if (isPersonalMeeting(history)) {
      channelName = PERSONAL_MEETING_CHANNEL_NAME;
    } else {
      try {
        const channels = await listGuildChannelsCached(input.serverId);
        channelName =
          channels.find((channel) => channel.id === channelId)?.name ??
          channelId;
      } catch (err) {
        if (isDiscordApiError(err) && err.status === 429) {
          throw new TRPCError({
            code: "TOO_MANY_REQUESTS",
            message: "Discord rate limited. Please retry.",
          });
        }
        // If we cannot resolve names, continue with the id.
        channelName = channelId;
      }
    }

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
    const summaryFeedback = ctx.user
      ? await getMeetingSummaryFeedback({
          channelIdTimestamp: history.channelId_timestamp,
          userId: ctx.user.id,
        })
      : undefined;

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
        summaryFeedback: summaryFeedback?.rating,
        attendees: resolveMeetingAttendees(history),
        events,
      },
    };
  });

const updateNotes = authedProcedure
  .input(
    z.object({
      serverId: z.string(),
      meetingId: z.string(),
      delta: z
        .object({
          ops: z.array(z.unknown()),
        })
        .passthrough(),
      expectedPreviousVersion: z.number().min(1),
    }),
  )
  .mutation(async function updateNotesMutation({ ctx, input }) {
    const history = await requireNotesEditor(ctx, input, "edit");

    const currentVersion = history.notesVersion ?? 1;
    const expectedVersion = input.expectedPreviousVersion;
    if (expectedVersion !== currentVersion) {
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "Could not save because the notes were updated elsewhere. Refresh and try again.",
      });
    }

    const deltaSize = safeJsonStringifyByteLength(input.delta);
    if (deltaSize === null) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Notes content could not be parsed.",
      });
    }

    if (deltaSize > NOTES_EDITOR_DELTA_JSON_BYTE_LIMIT) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Notes content is too large to save.",
      });
    }

    let markdownNotes: string;
    try {
      markdownNotes = quillDeltaToMarkdown(input.delta);
    } catch (error) {
      console.warn("Failed to convert quill delta to markdown", error);
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "Unable to convert notes to Markdown. Try removing unsupported formatting and retry.",
      });
    }

    markdownNotes = (await createMeetingMentionReplacer(history)).toMarkdown(
      markdownNotes,
    );

    if (markdownNotes.length === 0) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Notes cannot be empty.",
      });
    }

    if (utf8ByteLength(markdownNotes) > NOTES_EDITOR_MARKDOWN_BYTE_LIMIT) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Notes are too large to save.",
      });
    }

    const saved = await updateMeeting({
      ...portalMeetingEditTarget(input, history, ctx.user.id),
      mutation: {
        kind: "notes",
        notes: markdownNotes,
        notesDelta: input.delta,
      },
      notesEdit: {
        expectedNotesVersion: expectedVersion,
        source: { type: "web_editor" },
      },
    });
    if (saved.kind === "conflict")
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "Could not save because the notes were updated elsewhere. Refresh and try again.",
      });
    return { ok: true, kind: saved.kind, delivery: saved.delivery };
  });

const importNotes = authedProcedure
  .input(
    z.object({
      serverId: z.string(),
      meetingId: z.string(),
      notes: z.string().min(1).max(NOTES_EDITOR_MARKDOWN_BYTE_LIMIT),
      mode: z.enum(["replace", "append"]),
      ...importNotesSourceFields,
      expectedPreviousVersion: z.number().min(1),
    }),
  )
  .mutation(async function importNotesMutation({ ctx, input }) {
    const history = await requireNotesEditor(ctx, input, "import");

    const currentVersion = history.notesVersion ?? 1;
    const expectedVersion = input.expectedPreviousVersion;
    if (expectedVersion !== currentVersion) {
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "Could not import because the notes were updated elsewhere. Refresh and try again.",
      });
    }

    const importedNotes = normalizeImportedNotes(input.notes);
    if (importedNotes.length === 0) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Imported notes cannot be empty.",
      });
    }

    const source = normalizeImportedNotesSource(input);
    let markdownNotes = buildImportedMeetingNotes({
      currentNotes: history.notes,
      importedNotes,
      mode: input.mode,
      source,
    });

    markdownNotes = (await createMeetingMentionReplacer(history)).toMarkdown(
      markdownNotes,
    );

    if (utf8ByteLength(markdownNotes) > NOTES_EDITOR_MARKDOWN_BYTE_LIMIT) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Imported notes are too large to save.",
      });
    }

    const saved = await updateMeeting({
      ...portalMeetingEditTarget(input, history, ctx.user.id),
      mutation: { kind: "notes", notes: markdownNotes, notesDelta: null },
      notesEdit: {
        expectedNotesVersion: expectedVersion,
        source: {
          type: "manual_import",
          importMode: input.mode,
          sourceName: source.sourceName,
          sourceUrl: source.sourceUrl,
        },
      },
    });
    if (saved.kind === "conflict")
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "Could not import because the notes were updated elsewhere. Refresh and try again.",
      });
    return { ok: true, kind: saved.kind, delivery: saved.delivery };
  });

const setArchived = authedProcedure
  .input(
    z.object({
      serverId: z.string(),
      meetingId: z.string(),
      archived: z.boolean(),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    const history = await requireMetadataEditor(ctx, input);

    return saveMeetingArchive({
      guildId: input.serverId,
      channelId_timestamp: input.meetingId,
      archived: input.archived,
      archivedByUserId: ctx.user.id,
      expectedAccessVersion: history.accessVersion ?? 0,
    });
  });

const rename = authedProcedure
  .input(
    z.object({
      serverId: z.string(),
      meetingId: z.string(),
      meetingName: z.string().min(1).max(60),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    const history = await requireMetadataEditor(ctx, input);

    const normalized = normalizeMeetingName(input.meetingName);
    if (!normalized) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: MEETING_NAME_REQUIREMENTS,
      });
    }
    const meetingName = await resolveUniqueMeetingName({
      guildId: input.serverId,
      desiredName: normalized,
      excludeMeetingId: history.meetingId,
    });
    const saved = await updateMeeting({
      ...portalMeetingEditTarget(input, history, ctx.user.id),
      mutation: { kind: "rename", meetingName },
    });
    if (saved.kind === "conflict")
      throw new TRPCError({
        code: "CONFLICT",
        message: "Meeting changed. Refresh and try again.",
      });
    return { meetingName, kind: saved.kind, delivery: saved.delivery };
  });

const suggestNotesCorrection = correctionProcedure
  .input(
    z.object({
      serverId: z.string(),
      meetingId: z.string(),
      suggestion: z.string().min(1).max(1500),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    const { changed, token, diff } = await suggestCorrection(
      {
        source: "web",
        user: ctx.user,
        session: ctx.req.session,
        operation: ctx.operation,
      },
      input,
    );
    return { changed, token, diff };
  });

const applyNotesCorrection = correctionProcedure
  .input(
    z.object({
      serverId: z.string(),
      meetingId: z.string(),
      token: z.string().min(1).max(128),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    return applyCorrection(
      {
        source: "web",
        user: ctx.user,
        session: ctx.req.session,
        operation: ctx.operation,
      },
      input,
    );
  });

const personalShareState = authedProcedure
  .input(z.object({ serverId: z.string(), meetingId: z.string() }))
  .query(async ({ ctx, input }) => {
    const history = await getMeetingOrThrow(input.serverId, input.meetingId);
    ensurePersonalMeetingOwner({ meeting: history, userId: ctx.user.id });
    return {
      accessGrants: history.accessGrants ?? [],
    };
  });

const setPersonalShareGrants = authedProcedure
  .input(
    z.object({
      serverId: z.string(),
      meetingId: z.string(),
      ...personalTargets,
    }),
  )
  .mutation(async ({ ctx, input }) => {
    const history = await getMeetingOrThrow(input.serverId, input.meetingId);
    ensurePersonalMeetingOwner({ meeting: history, userId: ctx.user.id });
    const accessGrants = buildPersonalAccessGrants({
      userIds: input.userIds,
      guildIds: input.guildIds,
      sharedByUserId: ctx.user.id,
      existing: history.accessGrants,
    });
    const ok = await updateMeetingAccessGrantsService({
      guildId: input.serverId,
      channelId_timestamp: input.meetingId,
      accessGrants,
    });
    if (!ok) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found" });
    }
    return { accessGrants };
  });

export const meetingsRouter = router({
  firstMeeting,
  list,
  myList,
  resolveLiveLink,
  detail,
  personalShareState,
  setPersonalShareGrants,
  setArchived,
  rename,
  suggestNotesCorrection,
  applyNotesCorrection,
  updateNotes,
  importNotes,
});
