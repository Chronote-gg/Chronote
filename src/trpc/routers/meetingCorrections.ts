import { approvedCorrectionMutation } from "../../services/approvedMeetingCorrection";
import { updateMeeting } from "../../services/meetingUpdateService";
import { TRPCError } from "@trpc/server";
import { buildRequesterTag } from "../../utils/requesterTag";
import { v4 as uuidv4 } from "uuid";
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
import {
  ensureManageGuildWithUserToken,
  type GuildSessionCache,
} from "../../services/guildAccessService";
import {
  createNotesCorrectionTokenStore,
  type NotesCorrectionTokenRecord,
} from "../../services/notesCorrectionTokenStore";
import { fetchJsonFromS3 } from "../../services/storageService";
import { DICTIONARY_TEACHING_TOKEN_TTL_MS } from "../../types/dictionaryTeaching";
import { formatHunkDiff } from "../../utils/diff";
import { getLangfuseChatPrompt } from "../../services/langfusePromptService";
import { generateMeetingSummaries } from "../../services/meetingSummaryService";
import { resolveModelChoicesForContext } from "../../services/modelChoiceService";
import {
  buildModelOverrides,
  getModelChoice,
} from "../../services/modelFactory";
import {
  resolveChatParamsForRole,
  resolveModelParamsForContext,
} from "../../services/openaiModelParams";
import { generateOpenAIText } from "../../services/openaiTextService";
import type { MeetingHistory, SuggestionHistoryEntry } from "../../types/db";
import type { TranscriptPayload } from "../../types/transcript";
import { resolveAttendeeAccessEnabled } from "../../services/attendeeAccessSetting";
import { buildMentionRosters } from "../../services/mentionRosterService";
import {
  isPersonalMeeting,
  PERSONAL_MEETING_CHANNEL_NAME,
  PERSONAL_MEETING_SERVER_NAME,
  resolveMeetingOwnerUserId,
} from "../../utils/meetingOwnership";
import {
  collectMentionIds,
  mergeAllowedMentions,
  stripUnknownMentions,
} from "../../utils/mentionSanitizer";
import { stripCodeFences } from "../../utils/text";
import {
  assertPortalMeetingAccessVersion,
  ensurePortalUserCanAccessMeeting,
  portalMeetingEditTarget,
  getMeetingOrThrow,
  ensurePortalUserCanManageMeetingChannel,
  parseChannelIdTimestamp,
} from "./meetingEditPermissions";
import { getMeetingHistoryService } from "../../services/meetingHistoryService";
import { resolveMeetingArtifactAccess } from "../../services/meetingArtifactAccessService";
import type { RuntimeApiOperation } from "../../services/runtimeApiOperationService";
import { ensureMcpMeetingAccess } from "../../services/mcpMeetingAccess";
import { ensurePersonalMeetingOwner } from "../../services/personalMeetingShares";

type Target = { serverId: string; meetingId: string };
type Context = {
  source: "desktop" | "web";
  user: {
    id: string;
    username?: string | null;
    discriminator?: string | null;
    accessToken?: string;
  };
  session?: GuildSessionCache;
  operation: RuntimeApiOperation;
};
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
  source: Context["source"];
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
        traceName: "notes-correction-" + options.source,
        generationName: "notes-correction-" + options.source,
        tags: ["feature:notes_correction", "surface:" + options.source],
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
    console.error(
      "Failed to generate corrected notes",
      options.source,
      error instanceof Error ? error.name : "unknown",
    );
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Failed to generate a correction proposal. Please try again in a moment.",
    });
  }
}

async function checkAccess(
  ctx: Context,
  input: Target,
  history: MeetingHistory,
) {
  if (ctx.source === "desktop") {
    if (isPersonalMeeting(history))
      ensurePersonalMeetingOwner({ meeting: history, userId: ctx.user.id });
    return ctx.operation.read(() =>
      ensureMcpMeetingAccess({
        guildId: input.serverId,
        meeting: history,
        userId: ctx.user.id,
      }),
    );
  }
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
      session: ctx.session,
      userId: ctx.user.id,
      attendeeOverrideEnabled,
    }),
  );
}
function checkVersion(history: MeetingHistory, version?: number) {
  if (version !== undefined && (history.notesVersion ?? 1) !== version)
    throw new TRPCError({ code: "CONFLICT" });
}
async function recheck(ctx: Context, input: Target, history: MeetingHistory) {
  if (ctx.source === "web") return assertPortalMeetingAccessVersion(history);
  const latest = await getMeetingOrThrow(input.serverId, input.meetingId);
  await checkAccess(ctx, input, latest);
  if (latest.accessVersion !== history.accessVersion)
    throw new TRPCError({ code: "CONFLICT" });
  checkVersion(latest, history.notesVersion ?? 1);
}
function teachingMaterial(
  ctx: Context,
  diff: string,
  transcript: string,
  suggestion: string,
) {
  if (ctx.source === "desktop") return {};
  const notesDiff = boundDictionaryTeachingNotesDiff(diff);
  const transcriptExcerpt = selectDictionaryTeachingTranscriptExcerpt({
    transcript,
    instruction: suggestion,
    notesDiff,
  });
  return { notesDiff, transcriptExcerpt };
}
export async function suggestCorrection(
  ctx: Context,
  input: Target & { suggestion: string; notesVersion?: number },
) {
  const stored = await ctx.operation.read(() =>
    getMeetingHistoryService(input.serverId, input.meetingId),
  );
  const history = stored && { ...stored };
  if (!history || !history.notes) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Meeting notes not found",
    });
  }

  const channelId =
    history.channelId ?? parseChannelIdTimestamp(input.meetingId).channelId;

  await checkAccess(ctx, input, history);
  checkVersion(history, input.notesVersion);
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
    source: ctx.source,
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
      source: ctx.source,
      currentNotes: history.notes!,
      transcript,
      suggestion: input.suggestion,
      requesterTag,
      meeting: history,
      previousSuggestions: history.suggestionsHistory,
      modelParams: modelParams.notesCorrection,
      modelOverride: modelChoices.notesCorrection,
    });

    await recheck(ctx, input, history);
    return corrected;
  });
  cleanupExpiredPendingNotesCorrections();
  const diff = buildUnifiedDiffForUi(history.notes, newNotes);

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

    accessVersion: history.accessVersion,
    ...teachingMaterial(ctx, diff, transcript, input.suggestion),
  };
  const changed = newNotes.trim() !== history.notes.trim();
  if (changed || ctx.source === "web") {
    await ctx.operation.mutate(() =>
      notesCorrectionTokenStore.set(token, record),
    );
  }
  return {
    token,
    diff: changed ? diff : "",
    changed,
    expiresAtMs,
    newNotes,
    history,
  };
}
async function prepareTeaching(
  ctx: Context,
  input: Target,
  history: MeetingHistory,
  pending: NotesCorrectionTokenRecord,
  correctionId: string,
) {
  let dictionaryTeachingContextToken: string | undefined;
  let dictionaryTeachingContextExpiresAtMs: number | undefined;

  if (ctx.source === "desktop")
    return {
      dictionaryTeachingContextToken,
      dictionaryTeachingContextExpiresAtMs,
    };
  const [canTeachDictionary, artifactAccess] = await Promise.all([
    ensureManageGuildWithUserToken(ctx.user.accessToken, input.serverId, {
      session: ctx.session,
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
    canTeachDictionary === true &&
    (pending.notesDiff || teachingTranscriptExcerpt)
  ) {
    try {
      dictionaryTeachingContextToken = uuidv4();
      dictionaryTeachingContextExpiresAtMs =
        Date.now() + DICTIONARY_TEACHING_TOKEN_TTL_MS;
      await ctx.operation.mutate(() =>
        dictionaryTeachingTokenStore.setContext(
          dictionaryTeachingContextToken!,
          {
            guildId: input.serverId,
            requesterId: ctx.user.id,
            expiresAtMs: dictionaryTeachingContextExpiresAtMs!,
            context: {
              source: "notes_correction",
              meetingId: input.meetingId,
              correctionId,
              notesDiff: pending.notesDiff,
              transcriptExcerpt: teachingTranscriptExcerpt,
            },
          },
        ),
      );
    } catch (error) {
      ctx.operation.signal.throwIfAborted();
      dictionaryTeachingContextToken = undefined;
      dictionaryTeachingContextExpiresAtMs = undefined;
      console.warn(
        "Failed creating dictionary teaching context after correction",
        error,
      );
    }
  }

  return {
    dictionaryTeachingContextToken,
    dictionaryTeachingContextExpiresAtMs,
  };
}
async function loadProposal(ctx: Context, input: Target & { token: string }) {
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

  const desktop = pending.suggestion.source === "desktop";
  if (
    desktop !== (ctx.source === "desktop") ||
    (desktop && pending.requesterId !== ctx.user.id)
  )
    throw new TRPCError({ code: "NOT_FOUND" });
  const stored = await ctx.operation.read(() =>
    getMeetingHistoryService(input.serverId, input.meetingId),
  );
  const history = stored && { ...stored };
  if (!history) {
    await ctx.operation.mutate(() =>
      notesCorrectionTokenStore.delete(input.token),
    );
    throw new TRPCError({ code: "NOT_FOUND", message: "Meeting not found" });
  }

  const channelId =
    history.channelId ?? parseChannelIdTimestamp(input.meetingId).channelId;

  await checkAccess(ctx, input, history);
  if (desktop) {
    if (history.accessVersion !== pending.accessVersion)
      throw new TRPCError({ code: "CONFLICT" });
    checkVersion(history, pending.notesVersion);
  }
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

  return { history, pending, channelId };
}

export async function applyCorrection(
  ctx: Context,
  input: Target & { token: string },
) {
  const { pending, history, channelId } = await loadProposal(ctx, input);
  const newVersion = (pending.notesVersion ?? 1) + 1;
  const correctionId = pending.correctionId ?? uuidv4();
  const appliedSuggestion: SuggestionHistoryEntry = {
    ...pending.suggestion,
    correctionId,
    source: ctx.source,
    baseNotesVersion: pending.notesVersion,
    resultingNotesVersion: newVersion,
  };

  // Generate summaries before any mutations

  const { serverName, channelName } = isPersonalMeeting(history)
    ? {
        serverName: PERSONAL_MEETING_SERVER_NAME,
        channelName: PERSONAL_MEETING_CHANNEL_NAME,
      }
    : await ctx.operation.read(() =>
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
  const summarySentence = summaries.summarySentence ?? history.summarySentence;
  const summaryLabel = summaries.summaryLabel ?? history.summaryLabel;

  if (ctx.source === "desktop")
    await ctx.operation.read(() => recheck(ctx, input, history));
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

  const teaching = await prepareTeaching(
    ctx,
    input,
    history,
    pending,
    correctionId,
  );
  await ctx.operation.mutate(() =>
    notesCorrectionTokenStore.delete(input.token),
  );
  return {
    ok: true,
    kind: saved.kind,
    delivery: saved.delivery,

    ...teaching,
    dictionaryTeachingInstruction: appliedSuggestion.text,
  };
}
