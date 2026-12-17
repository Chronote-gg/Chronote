import { buildRequesterTag } from "../requesterTag";
import { TRPCError } from "@trpc/server";
import { v4 as uuidv4 } from "uuid";
import { z } from "zod";
import { approvedCorrectionMutation } from "../../services/approvedMeetingCorrection";
import { resolveAttendeeAccessEnabled } from "../../services/attendeeAccessSetting";
import { config } from "../../services/configService";
import {
  boundDictionaryTeachingNotesDiff,
  selectDictionaryTeachingTranscriptExcerpt,
} from "../../services/dictionaryTeachingContextService";
import { createDictionaryTeachingTokenStore } from "../../services/dictionaryTeachingTokenStore";
import {
  listBotGuildsCached,
  listGuildChannelsCached,
} from "../../services/discordCacheService";
import { ensureManageGuildWithUserToken } from "../../services/guildAccessService";
import { getLangfuseChatPrompt } from "../../services/langfusePromptService";
import { resolveMeetingArtifactAccess } from "../../services/meetingArtifactAccessService";
import { getMeetingHistoryService } from "../../services/meetingHistoryService";
import { generateMeetingSummaries } from "../../services/meetingSummaryService";
import { updateMeeting } from "../../services/meetingUpdateService";
import { buildMentionRosters } from "../../services/mentionRosterService";
import { resolveModelChoicesForContext } from "../../services/modelChoiceService";
import {
  buildModelOverrides,
  getModelChoice,
} from "../../services/modelFactory";
import {
  createNotesCorrectionTokenStore,
  type NotesCorrectionTokenRecord,
} from "../../services/notesCorrectionTokenStore";
import {
  resolveChatParamsForRole,
  resolveModelParamsForContext,
} from "../../services/openaiModelParams";
import { generateOpenAIText } from "../../services/openaiTextService";
import type { RuntimeApiOperation } from "../../services/runtimeApiOperationService";
import { fetchJsonFromS3 } from "../../services/storageService";
import type { MeetingHistory, SuggestionHistoryEntry } from "../../types/db";
import { DICTIONARY_TEACHING_TOKEN_TTL_MS } from "../../types/dictionaryTeaching";
import type { TranscriptPayload } from "../../types/transcript";
import { formatHunkDiff } from "../../utils/diff";
import {
  isPersonalMeeting,
  resolveMeetingOwnerUserId,
} from "../../utils/meetingOwnership";
import {
  collectMentionIds,
  mergeAllowedMentions,
  stripUnknownMentions,
} from "../../utils/mentionSanitizer";
import { stripCodeFences } from "../../utils/text";
import type { AuthedProfile, TrpcContext } from "../context";
import { correctionProcedure } from "../trpc";
import {
  assertPortalMeetingAccessVersion,
  ensurePortalUserCanAccessMeeting,
  portalMeetingEditTarget,
  ensurePortalUserCanManageMeetingChannel,
  parseChannelIdTimestamp,
} from "./meetingEditPermissions";

const NOTES_CORRECTION_DIFF_LINE_LIMIT = 600;
const NOTES_CORRECTION_DIFF_CHAR_LIMIT = 12_000;

const NOTES_CORRECTION_TOKEN_TTL_MS = 15 * 60 * 1000;
const NOTES_CORRECTION_MAX_PENDING = 200;

const notesCorrectionTokenStore = createNotesCorrectionTokenStore({
  maxPending: NOTES_CORRECTION_MAX_PENDING,
});
const dictionaryTeachingTokenStore = createDictionaryTeachingTokenStore({
  maxPending: NOTES_CORRECTION_MAX_PENDING,
});

const resolveGuildAndChannelNamesForPrompt = async (options: {
  guildId: string;
  channelId: string;
}): Promise<{ serverName: string; channelName: string }> => {
  const [guilds, channels] = await Promise.all([
    listBotGuildsCached(),
    listGuildChannelsCached(options.guildId),
  ]);
  const serverName =
    guilds.find((guild) => guild.id === options.guildId)?.name ??
    options.guildId;
  const channelName =
    channels.find((channel) => channel.id === options.channelId)?.name ??
    options.channelId;
  return { serverName, channelName };
};

const cleanupExpiredPendingNotesCorrections = () => {
  notesCorrectionTokenStore.cleanup();
};

const buildUnifiedDiffForUi = (current: string, proposed: string): string =>
  formatHunkDiff(current, proposed, {
    charLimit: NOTES_CORRECTION_DIFF_CHAR_LIMIT,
    lineLimit: NOTES_CORRECTION_DIFF_LINE_LIMIT,
  });

const formatSuggestionsForPrompt = (suggestions?: SuggestionHistoryEntry[]) => {
  if (!suggestions || suggestions.length === 0) {
    return "None recorded yet.";
  }
  return suggestions
    .map((entry) => {
      const label = entry.displayName || entry.userTag || entry.userId;
      return `- [${new Date(entry.createdAt).toISOString()}] ${label}: ${entry.text}`;
    })
    .join("\n");
};

async function generateCorrectedNotes(options: {
  signal?: AbortSignal;
  currentNotes: string;
  transcript: string;
  suggestion: string;
  requesterTag: string;
  /** Supplies the rosters, so a correction can add a mention rather than a bare name. */
  meeting: Pick<MeetingHistory, "guildId" | "ownershipScope" | "participants">;
  previousSuggestions?: SuggestionHistoryEntry[];
  modelParams?: Parameters<typeof resolveChatParamsForRole>[0]["config"];
  modelOverride?: string;
}): Promise<string> {
  options.signal?.throwIfAborted();
  const priorSuggestions = formatSuggestionsForPrompt(
    options.previousSuggestions,
  );
  const rosters = await buildMentionRosters(options.meeting);
  options.signal?.throwIfAborted();
  const { messages, langfusePrompt } = await getLangfuseChatPrompt({
    name: config.langfuse.notesCorrectionPromptName,
    variables: {
      currentNotes: options.currentNotes,
      priorSuggestions,
      transcript: options.transcript,
      requesterTag: options.requesterTag,
      suggestion: options.suggestion,
      participantRoster: rosters.participantRoster,
      roles: rosters.roles,
    },
  });

  try {
    const modelChoice = getModelChoice(
      "notesCorrection",
      buildModelOverrides(
        options.modelOverride
          ? { notesCorrection: options.modelOverride }
          : undefined,
      ),
    );
    const chatParams = resolveChatParamsForRole({
      role: "notesCorrection",
      model: modelChoice.model,
      config: options.modelParams,
    });
    options.signal?.throwIfAborted();
    const content = await generateOpenAIText({
      model: modelChoice.model,
      input: messages,
      modelParams: chatParams,
      signal: options.signal,
      tracing: {
        traceName: "notes-correction-web",
        generationName: "notes-correction-web",
        tags: ["feature:notes_correction", "surface:web"],
        metadata: { requesterTag: options.requesterTag },
        langfusePrompt,
      },
    });
    options.signal?.throwIfAborted();

    if (content && content.trim().length > 0) {
      // A correction may keep the mentions already in the notes and may add one
      // the rosters offered, but anything outside both was invented.
      return stripUnknownMentions(
        stripCodeFences(content.trim()),
        mergeAllowedMentions(collectMentionIds(options.currentNotes), {
          userIds: rosters.allowedUserIds,
          roleIds: rosters.allowedRoleIds,
        }),
      );
    }

    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Failed to generate a correction proposal. Please try again in a moment.",
    });
  } catch (error) {
    options.signal?.throwIfAborted();
    console.error("Failed to generate corrected notes (web):", error);
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Failed to generate a correction proposal. Please try again in a moment.",
    });
  }
}

type CorrectionContext = TrpcContext & {
  user: AuthedProfile;
  operation: RuntimeApiOperation;
};
type CorrectionTarget = { serverId: string; meetingId: string };

async function requireCorrectionAccess(
  ctx: CorrectionContext,
  input: CorrectionTarget,
  history: MeetingHistory,
) {
  const channelId =
    history.channelId ?? parseChannelIdTimestamp(input.meetingId).channelId;
  const attendeeOverrideEnabled = isPersonalMeeting(history)
    ? true
    : await ctx.operation.read(() =>
        resolveAttendeeAccessEnabled(input.serverId),
      );
  await ctx.operation.read(() =>
    ensurePortalUserCanAccessMeeting({
      accessToken: ctx.user.accessToken,
      guildId: input.serverId,
      meeting: history,
      session: ctx.req.session,
      userId: ctx.user.id,
      attendeeOverrideEnabled,
    }),
  );
  return channelId;
}

export const suggestNotesCorrection = correctionProcedure
  .input(
    z.object({
      serverId: z.string(),
      meetingId: z.string(),
      suggestion: z.string().min(1).max(1500),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    const history = await ctx.operation.read(() =>
      getMeetingHistoryService(input.serverId, input.meetingId),
    );
    if (!history || !history.notes) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Meeting notes not found",
      });
    }

    const channelId = await requireCorrectionAccess(ctx, input, history);

    const transcriptPayload = history.transcriptS3Key
      ? await ctx.operation.read(() =>
          fetchJsonFromS3<TranscriptPayload>(history.transcriptS3Key!),
        )
      : undefined;
    const transcript = transcriptPayload?.text ?? "";

    const requesterTag = buildRequesterTag(ctx.user);
    const correctionId = uuidv4();
    const baseNotesVersion = history.notesVersion ?? 1;
    const suggestionEntry: SuggestionHistoryEntry = {
      correctionId,
      userId: ctx.user.id,
      userTag: requesterTag,
      displayName: ctx.user.username ?? requesterTag,
      text: input.suggestion,
      createdAt: new Date().toISOString(),
      source: "web",
      baseNotesVersion,
    };

    const modelParams = await ctx.operation.read(() =>
      resolveModelParamsForContext({
        guildId: input.serverId,
        channelId,
        userId: ctx.user.id,
      }),
    );
    const modelChoices = await ctx.operation.read(() =>
      resolveModelChoicesForContext({
        guildId: input.serverId,
        channelId,
        userId: ctx.user.id,
      }),
    );

    const newNotes = await ctx.operation.read(async () => {
      const corrected = await generateCorrectedNotes({
        signal: ctx.operation.signal,
        currentNotes: history.notes!,
        transcript,
        suggestion: input.suggestion,
        requesterTag,
        meeting: history,
        previousSuggestions: history.suggestionsHistory,
        modelParams: modelParams.notesCorrection,
        modelOverride: modelChoices.notesCorrection,
      });
      await assertPortalMeetingAccessVersion(history);
      return corrected;
    });
    cleanupExpiredPendingNotesCorrections();
    const diff = buildUnifiedDiffForUi(history.notes, newNotes);
    const notesDiff = boundDictionaryTeachingNotesDiff(diff);
    const transcriptExcerpt = selectDictionaryTeachingTranscriptExcerpt({
      transcript,
      instruction: input.suggestion,
      notesDiff,
    });
    const token = uuidv4();
    const expiresAtMs = Date.now() + NOTES_CORRECTION_TOKEN_TTL_MS;
    const record: NotesCorrectionTokenRecord = {
      guildId: input.serverId,
      meetingId: input.meetingId,
      correctionId,
      expiresAtMs,
      notesVersion: baseNotesVersion,
      requesterId: ctx.user.id,
      newNotes,
      suggestion: suggestionEntry,
      notesDiff,
      transcriptExcerpt,
    };
    await ctx.operation.mutate(() =>
      notesCorrectionTokenStore.set(token, record),
    );

    return {
      token,
      diff: newNotes.trim() !== history.notes.trim() ? diff : "",
      changed: newNotes.trim() !== history.notes.trim(),
    };
  });

async function loadCorrectionForApproval(
  ctx: CorrectionContext,
  input: CorrectionTarget & { token: string },
) {
  cleanupExpiredPendingNotesCorrections();
  const pending = await ctx.operation.read(() =>
    notesCorrectionTokenStore.get(input.token),
  );
  if (!pending) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "This correction request has expired.",
    });
  }
  if (
    pending.guildId !== input.serverId ||
    pending.meetingId !== input.meetingId
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Correction request does not match meeting.",
    });
  }

  const history = await ctx.operation.read(() =>
    getMeetingHistoryService(input.serverId, input.meetingId),
  );
  if (!history) {
    await ctx.operation.mutate(() =>
      notesCorrectionTokenStore.delete(input.token),
    );
    throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found" });
  }

  const channelId = await requireCorrectionAccess(ctx, input, history);
  const isMeetingOwner = resolveMeetingOwnerUserId(history) === ctx.user.id;
  const isRequester = pending.requesterId === ctx.user.id;

  if (!isMeetingOwner && !isRequester) {
    if (history.isAutoRecording) {
      await ctx.operation.read(() =>
        ensurePortalUserCanManageMeetingChannel({
          guildId: input.serverId,
          channelId,
          userId: ctx.user.id,
        }),
      );
    } else {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Only the meeting starter can apply corrections for this meeting.",
      });
    }
  }

  return { pending, history, channelId };
}

async function saveCorrectionTeachingContext({
  ctx,
  input,
  history,
  pending,
  correctionId,
}: {
  ctx: CorrectionContext;
  input: CorrectionTarget;
  history: MeetingHistory;
  pending: NotesCorrectionTokenRecord;
  correctionId: string;
}) {
  const [canTeachDictionary, artifactAccess] = await Promise.all([
    ensureManageGuildWithUserToken(ctx.user.accessToken, input.serverId, {
      session: ctx.req.session,
      userId: ctx.user.id,
    }),
    resolveMeetingArtifactAccess(history).catch((error) => {
      console.warn(
        "Failed resolving transcript access for dictionary teaching context",
        error,
      );
      return null;
    }),
  ]);
  const teachingTranscriptExcerpt = artifactAccess?.transcriptAccessEnabled
    ? pending.transcriptExcerpt
    : undefined;
  if (
    canTeachDictionary !== true ||
    !(pending.notesDiff || teachingTranscriptExcerpt)
  ) {
    return;
  }
  try {
    const token = uuidv4();
    const expiresAtMs = Date.now() + DICTIONARY_TEACHING_TOKEN_TTL_MS;
    await ctx.operation.mutate(() =>
      dictionaryTeachingTokenStore.setContext(token, {
        guildId: input.serverId,
        requesterId: ctx.user.id,
        expiresAtMs,
        context: {
          source: "notes_correction",
          meetingId: input.meetingId,
          correctionId,
          notesDiff: pending.notesDiff,
          transcriptExcerpt: teachingTranscriptExcerpt,
        },
      }),
    );
    return { token, expiresAtMs };
  } catch (error) {
    ctx.operation.signal.throwIfAborted();
    console.warn(
      "Failed creating dictionary teaching context after correction",
      error,
    );
  }
}

export const applyNotesCorrection = correctionProcedure
  .input(
    z.object({
      serverId: z.string(),
      meetingId: z.string(),
      token: z.string().min(1).max(128),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    const { pending, history, channelId } = await loadCorrectionForApproval(
      ctx,
      input,
    );

    const newVersion = (pending.notesVersion ?? 1) + 1;
    const correctionId = pending.correctionId ?? uuidv4();
    const appliedSuggestion: SuggestionHistoryEntry = {
      ...pending.suggestion,
      correctionId,
      source: "web",
      baseNotesVersion: pending.notesVersion,
      resultingNotesVersion: newVersion,
    };

    // Generate summaries before any mutations
    const { serverName, channelName } = await ctx.operation.read(() =>
      resolveGuildAndChannelNamesForPrompt({
        guildId: input.serverId,
        channelId,
      }),
    );
    const summaryModelParams = await ctx.operation.read(() =>
      resolveModelParamsForContext({
        guildId: input.serverId,
        channelId,
        userId: ctx.user.id,
      }),
    );
    const summaryModelChoices = await ctx.operation.read(() =>
      resolveModelChoicesForContext({
        guildId: input.serverId,
        channelId,
        userId: ctx.user.id,
      }),
    );
    const meetingDate = history.timestamp
      ? new Date(history.timestamp)
      : new Date();
    const summaries = await ctx.operation.read(() =>
      generateMeetingSummaries({
        signal: ctx.operation.signal,
        guildId: input.serverId,
        notes: pending.newNotes,
        serverName,
        channelName,
        tags: history.tags,
        now: meetingDate,
        meetingId: history.meetingId,
        previousSummarySentence: history.summarySentence,
        previousSummaryLabel: history.summaryLabel,
        modelParams: summaryModelParams.meetingSummary,
        modelOverride: summaryModelChoices.meetingSummary,
      }),
    );
    const summarySentence =
      summaries.summarySentence ?? history.summarySentence;
    const summaryLabel = summaries.summaryLabel ?? history.summaryLabel;

    const saved = await updateMeeting({
      ...portalMeetingEditTarget(input, history, ctx.user.id),
      mutation: approvedCorrectionMutation({
        history,
        notes: pending.newNotes,
        summarySentence,
        summaryLabel,
      }),
      notesEdit: {
        expectedNotesVersion: pending.notesVersion,
        source: { type: "notes_correction", correctionId },
        suggestion: appliedSuggestion,
      },
      signal: ctx.operation.signal,
      operation: ctx.operation,
    });
    if (saved.kind === "conflict") {
      await ctx.operation.mutate(() =>
        notesCorrectionTokenStore.delete(input.token),
      );
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "Could not apply this correction because the notes were updated elsewhere. Please regenerate the correction and try again.",
      });
    }

    const teachingContext = await saveCorrectionTeachingContext({
      ctx,
      input,
      history,
      pending,
      correctionId,
    });

    await ctx.operation.mutate(() =>
      notesCorrectionTokenStore.delete(input.token),
    );
    return {
      ok: true,
      kind: saved.kind,
      delivery: saved.delivery,
      dictionaryTeachingContextToken: teachingContext?.token,
      dictionaryTeachingContextExpiresAtMs: teachingContext?.expiresAtMs,
      dictionaryTeachingInstruction: appliedSuggestion.text,
    };
  });
