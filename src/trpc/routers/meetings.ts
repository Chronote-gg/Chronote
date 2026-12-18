import { TRPCError } from "@trpc/server";
import quillDeltaToMarkdownModule from "quill-delta-to-markdown";
import { z } from "zod";
import { ensureManageGuildWithUserToken } from "../../services/guildAccessService";
import { updateMeetingAccessGrantsService } from "../../services/meetingHistoryService";
import { createMeetingMentionReplacer } from "../../services/meetingMentionService";
import {
  MEETING_NAME_REQUIREMENTS,
  normalizeMeetingName,
  resolveUniqueMeetingName,
} from "../../services/meetingNameService";
import { updateMeeting } from "../../services/meetingUpdateService";
import {
  deleteMeetingPermanently,
  MeetingArtifactsUnmatched,
  MeetingDeletionRefused,
  MeetingDeletionTimedOut,
  MeetingDiscordUnreachable,
  MeetingNotFoundForDeletion,
} from "../../services/meetingDeletionService";
import type { MeetingAccessGrant, MeetingHistory } from "../../types/db";
import {
  buildImportedMeetingNotes,
  normalizeImportedNotes,
} from "../../utils/importedNotes";
import {
  isPersonalMeeting,
  resolveMeetingOwnerUserId,
} from "../../utils/meetingOwnership";
import type { AuthedProfile, TrpcContext } from "../context";
import { authedProcedure, router } from "../trpc";
import { firstMeeting } from "./firstMeeting";
import { saveMeetingArchive } from "./meetingArchiveAction";
import {
  ensurePortalUserCanAccessMeeting,
  ensurePortalUserCanEditMeetingNotes,
  getMeetingOrThrow,
  portalMeetingEditTarget,
  parseChannelIdTimestamp,
} from "./meetingEditPermissions";
import {
  applyNotesCorrection,
  suggestNotesCorrection,
} from "./meetingNotesCorrections";
import { detail, list, myList, openLink } from "./meetingQueries";
import { resolveLiveLink } from "./resolveLiveLink";

// DynamoDB item size is capped at 400KB. Notes are also versioned in MeetingHistory,
// so we keep portal-edited notes bounded to avoid update failures.
const NOTES_EDITOR_MARKDOWN_BYTE_LIMIT = 30_000;
const NOTES_EDITOR_DELTA_JSON_BYTE_LIMIT = 80_000;
const IMPORT_NOTES_SOURCE_NAME_LIMIT = 100;
const IMPORT_NOTES_SOURCE_URL_LIMIT = 2048;
const PERSONAL_SHARE_TARGET_ID_PATTERN = /^\d{5,25}$/;
const PERSONAL_SHARE_TARGET_LIMIT = 50;

const isHttpSourceUrl = (value: string): boolean => {
  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

const importNotesSourceUrlSchema = z
  .string()
  .max(IMPORT_NOTES_SOURCE_URL_LIMIT)
  .url()
  .refine(isHttpSourceUrl, {
    message: "Source URL must start with http:// or https://",
  });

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

const ensurePersonalMeetingOwner = (options: {
  meeting: MeetingHistory;
  userId: string;
}) => {
  if (!isPersonalMeeting(options.meeting)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Personal meeting required.",
    });
  }
  if (resolveMeetingOwnerUserId(options.meeting) !== options.userId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the meeting owner can manage personal sharing.",
    });
  }
};

const buildPersonalAccessGrants = (input: {
  userIds: string[];
  guildIds: string[];
  sharedByUserId: string;
}): MeetingAccessGrant[] => {
  const sharedAt = new Date().toISOString();
  return [
    ...Array.from(new Set(input.userIds)).map((userId) => ({
      targetType: "user" as const,
      userId,
      role: "viewer" as const,
      sharedAt,
      sharedByUserId: input.sharedByUserId,
    })),
    ...Array.from(new Set(input.guildIds)).map((guildId) => ({
      targetType: "guild" as const,
      guildId,
      role: "viewer" as const,
      sharedAt,
      sharedByUserId: input.sharedByUserId,
    })),
  ];
};

type MeetingEditContext = TrpcContext & { user: AuthedProfile };
type MeetingTarget = { serverId: string; meetingId: string };

async function requireMeetingMetadataEdit(
  ctx: MeetingEditContext,
  input: MeetingTarget,
) {
  const history = await getMeetingOrThrow(input.serverId, input.meetingId);
  if (isPersonalMeeting(history)) {
    if (resolveMeetingOwnerUserId(history) === ctx.user.id) {
      return history;
    }
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the meeting owner can manage this meeting.",
    });
  }

  const allowed = await ensureManageGuildWithUserToken(
    ctx.user.accessToken,
    input.serverId,
    { session: ctx.req.session, userId: ctx.user.id },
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
  await ensurePortalUserCanAccessMeeting({
    userId: ctx.user.id,
    guildId: input.serverId,
    meeting: history,
    accessToken: ctx.user.accessToken,
    session: ctx.req.session,
  });
  return history;
}

async function requireMeetingNotesEdit(
  ctx: MeetingEditContext,
  input: MeetingTarget,
  forbiddenMessage: string,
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
    forbiddenMessage,
  });
  return history;
}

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
    const history = await requireMeetingNotesEdit(
      ctx,
      input,
      "Only the meeting starter can edit notes for this meeting.",
    );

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
      sourceName: z.string().max(IMPORT_NOTES_SOURCE_NAME_LIMIT).optional(),
      sourceUrl: importNotesSourceUrlSchema.optional(),
      expectedPreviousVersion: z.number().min(1),
    }),
  )
  .mutation(async function importNotesMutation({ ctx, input }) {
    const history = await requireMeetingNotesEdit(
      ctx,
      input,
      "Only the meeting starter can import notes for this meeting.",
    );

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

    const source = {
      sourceName: input.sourceName?.trim() || undefined,
      sourceUrl: input.sourceUrl?.trim() || undefined,
    };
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
    const history = await requireMeetingMetadataEdit(ctx, input);

    return saveMeetingArchive({
      guildId: input.serverId,
      channelId_timestamp: input.meetingId,
      archived: input.archived,
      archivedByUserId: ctx.user.id,
      expectedAccessVersion: history.accessVersion ?? 0,
    });
  });

const deleteMeeting = authedProcedure
  .input(z.object({ serverId: z.string(), meetingId: z.string() }))
  .mutation(async ({ ctx, input }) => {
    await requireMeetingMetadataEdit(ctx, input);
    try {
      await deleteMeetingPermanently({
        guildId: input.serverId,
        channelIdTimestamp: input.meetingId,
        userId: ctx.user.id,
      });
    } catch (error) {
      if (
        error instanceof MeetingDeletionRefused ||
        error instanceof MeetingDeletionTimedOut
      )
        throw new TRPCError({ code: "CONFLICT", message: error.message });
      if (error instanceof MeetingDiscordUnreachable)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: error.message,
        });
      if (error instanceof MeetingArtifactsUnmatched)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message:
            "This meeting's stored files could not be matched safely, so nothing more was deleted. Contact support.",
        });
      if (error instanceof MeetingNotFoundForDeletion)
        throw new TRPCError({ code: "NOT_FOUND", message: error.message });
      throw error;
    }
    return { ok: true };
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
    const history = await requireMeetingMetadataEdit(ctx, input);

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
      userIds: z
        .array(z.string().regex(PERSONAL_SHARE_TARGET_ID_PATTERN))
        .max(PERSONAL_SHARE_TARGET_LIMIT),
      guildIds: z
        .array(z.string().regex(PERSONAL_SHARE_TARGET_ID_PATTERN))
        .max(PERSONAL_SHARE_TARGET_LIMIT),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    const history = await getMeetingOrThrow(input.serverId, input.meetingId);
    ensurePersonalMeetingOwner({ meeting: history, userId: ctx.user.id });
    const accessGrants = buildPersonalAccessGrants({
      userIds: input.userIds,
      guildIds: input.guildIds,
      sharedByUserId: ctx.user.id,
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
  openLink,
  personalShareState,
  setPersonalShareGrants,
  setArchived,
  delete: deleteMeeting,
  rename,
  suggestNotesCorrection,
  applyNotesCorrection,
  updateNotes,
  importNotes,
});
