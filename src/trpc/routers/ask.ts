import {
  ALL_MEETINGS,
  askMeetingKey,
  askMeetingRef,
  matchesAskScope,
  type AskMeetingSelection,
} from "../../types/ask";
import {
  readAccountAskMeeting,
  resolveAskPrincipal,
  resolveAskSettings,
} from "../../services/askAccessService";
import { privateAskProcedure, serverAskProcedure } from "../askProcedure";
import { portalCandidates } from "../../services/portalGuildDiscovery";
import { readAskReferences } from "./accessibleGuildMeetings";
import { getMeetingHistoryRepository } from "../../repositories/meetingHistoryRepository";
import { ensureUserCanAccessMeeting } from "../../services/meetingAccessService";
import { watchGuildAccess } from "../../services/guildAccessWatch";
import { resolveGuildReader } from "../../services/guildReaderService";
import { isAskRunActive } from "../../types/askRun";
import type { AuthedProfile, TrpcContext } from "../context";
import { setTimeout as delay } from "node:timers/promises";
import {
  getAskApplicationRunByRequest,
  startAskApplicationRun,
  getAskApplicationRun,
  stopAskApplicationRun,
} from "../../services/askApplicationService";
import {
  searchMeetingsForUser,
  listMeetingsForUser,
} from "../../services/meetingSearchService";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  askWithConversation,
  getAskConversationWithMessages,
  getSharedConversationWithMessages,
  listSharedAskConversations,
  listAskConversations,
  renameAskConversation,
  setAskConversationArchived,
  setAskConversationVisibility,
} from "../../services/askConversationService";
import {
  ensureManageGuildWithUserToken,
  type GuildSessionCache,
} from "../../services/guildAccessService";
import { isDiscordRateLimitedError } from "../../services/discordRateLimitError";
import { publicProcedure, router } from "../trpc";
import { PERMISSION_REASONS } from "../permissions";

const meetingRef = z.object({
  serverId: z.string().min(1),
  id: z.string().min(1),
});
const contextSelections = z
  .array(z.union([z.string().min(1), meetingRef]))
  .max(3);

function validateContext(
  serverId: string,
  selections: AskMeetingSelection[] = [],
) {
  if (selections.some((selection) => !matchesAskScope(serverId, selection)))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Selected meeting is not available in this scope.",
    });
}

const resolveAskAccess = async (options: {
  accessToken: string;
  guildId: string;
  userId?: string;
  session?: GuildSessionCache;
}) => {
  const settings = await resolveAskSettings(options.guildId);
  if (options.guildId === ALL_MEETINGS) return { settings, isManager: false };
  let isManager = false;
  const manageCheck = await ensureManageGuildWithUserToken(
    options.accessToken,
    options.guildId,
    { userId: options.userId, session: options.session },
  );
  if (manageCheck === null && !settings.askMembersEnabled) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Discord rate limited. Please retry.",
      cause: { reason: PERMISSION_REASONS.discordRateLimited },
    });
  }
  if (manageCheck === true) {
    isManager = true;
  } else if (!settings.askMembersEnabled) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Ask is disabled for members",
      cause: { reason: PERMISSION_REASONS.askMembersDisabled },
    });
  }
  return { settings, isManager };
};

const resolveAskRouteAccess = (
  ctx: TrpcContext & { user: AuthedProfile },
  guildId: string,
) =>
  resolveAskAccess({
    accessToken: ctx.user.accessToken ?? "",
    guildId,
    userId: ctx.user.id,
    session: ctx.req.session,
  });

const ensureSharingAllowed = (
  policy: string,
  visibility?: "private" | "server" | "public",
) => {
  if (visibility === "private") return;
  if (policy === "off") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Sharing is disabled for this server",
      cause: { reason: PERMISSION_REASONS.askSharingDisabled },
    });
  }
  if (visibility === "public" && policy !== "public") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Public sharing is disabled for this server",
      cause: { reason: PERMISSION_REASONS.askSharingDisabled },
    });
  }
};

const settings = privateAskProcedure.query(async ({ input }) =>
  resolveAskSettings(input.serverId),
);

const ask = privateAskProcedure
  .input(
    z.object({
      question: z.string().min(1),
      conversationId: z.string().optional(),
      tags: z.array(z.string()).optional(),
      scope: z.enum(["guild", "channel"]).optional(),
      channelId: z.string().optional(),
      contextMeetingIds: contextSelections.optional(),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    await resolveAskRouteAccess(ctx, input.serverId);
    validateContext(input.serverId, input.contextMeetingIds);
    try {
      const result = await askWithConversation({
        userId: ctx.user.id,
        guildId: input.serverId,
        question: input.question,
        conversationId: input.conversationId,
        channelId: input.channelId,
        tags: input.tags,
        scope: input.scope,
        viewerUserId: ctx.user.id,
        contextMeetingIds: input.contextMeetingIds,
      });
      return result;
    } catch (error) {
      if (isDiscordRateLimitedError(error)) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Discord rate limited. Please retry.",
          cause: { reason: PERMISSION_REASONS.discordRateLimited },
        });
      }
      throw error;
    }
  });

const listConversations = privateAskProcedure.query(async ({ ctx, input }) => {
  await resolveAskRouteAccess(ctx, input.serverId);
  const conversations = await listAskConversations(ctx.user.id, input.serverId);
  return { conversations };
});

const listSharedConversations = serverAskProcedure
  .input(z.object({ serverId: z.string() }))
  .query(async ({ ctx, input }) => {
    const { settings } = await resolveAskRouteAccess(ctx, input.serverId);
    ensureSharingAllowed(settings.askSharingPolicy);
    const conversations = await listSharedAskConversations(
      input.serverId,
      ctx.user.id,
    );
    return { conversations };
  });

const getConversation = privateAskProcedure
  .input(z.object({ conversationId: z.string() }))
  .query(async ({ ctx, input }) => {
    await resolveAskRouteAccess(ctx, input.serverId);
    const result = await getAskConversationWithMessages(
      ctx.user.id,
      input.serverId,
      input.conversationId,
    );
    if (!result) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Conversation not found",
      });
    }
    return result;
  });

const getSharedConversation = serverAskProcedure
  .input(z.object({ serverId: z.string(), conversationId: z.string() }))
  .query(async ({ ctx, input }) => {
    const { settings } = await resolveAskRouteAccess(ctx, input.serverId);
    ensureSharingAllowed(settings.askSharingPolicy);
    const result = await getSharedConversationWithMessages(
      input.serverId,
      input.conversationId,
      ctx.user.id,
    );
    if (!result) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Conversation not found",
      });
    }
    return result;
  });

const getPublicConversation = publicProcedure
  .input(z.object({ serverId: z.string(), conversationId: z.string() }))
  .query(async ({ input }) => {
    const settings = await resolveAskSettings(input.serverId);
    if (settings.askSharingPolicy !== "public") {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Conversation not found",
      });
    }
    const result = await getSharedConversationWithMessages(
      input.serverId,
      input.conversationId,
    );
    if (!result || result.conversation.visibility !== "public") {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Conversation not found",
      });
    }
    return result;
  });

const rename = privateAskProcedure
  .input(
    z.object({
      conversationId: z.string(),
      title: z.string().min(1).max(120),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    await resolveAskRouteAccess(ctx, input.serverId);
    const updated = await renameAskConversation(
      ctx.user.id,
      input.serverId,
      input.conversationId,
      input.title,
    );
    if (!updated) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Conversation not found",
      });
    }
    return { conversation: updated };
  });

const setVisibility = serverAskProcedure
  .input(
    z.object({
      serverId: z.string(),
      conversationId: z.string(),
      visibility: z.enum(["private", "server", "public"]),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    const { settings } = await resolveAskRouteAccess(ctx, input.serverId);
    ensureSharingAllowed(settings.askSharingPolicy, input.visibility);
    const updated = await setAskConversationVisibility({
      userId: ctx.user.id,
      guildId: input.serverId,
      conversationId: input.conversationId,
      visibility: input.visibility,
      sharedByTag:
        ctx.user.discriminator && ctx.user.discriminator !== "0"
          ? `${ctx.user.username}#${ctx.user.discriminator}`
          : ctx.user.username,
    });
    if (!updated) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Conversation not found",
      });
    }
    return { conversation: updated };
  });

const setArchived = privateAskProcedure
  .input(
    z.object({
      conversationId: z.string(),
      archived: z.boolean(),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    await resolveAskRouteAccess(ctx, input.serverId);
    const updated = await setAskConversationArchived({
      userId: ctx.user.id,
      guildId: input.serverId,
      conversationId: input.conversationId,
      archived: input.archived,
    });
    if (!updated) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Conversation not found",
      });
    }
    return { conversation: updated };
  });

const runAddress = z.object({
  conversationId: z.string().min(1).max(128),
  runId: z.string().min(1).max(128),
});
const searchFilters = z.object({
  serverIds: z.array(z.string().min(1)).nonempty().optional(),
  meetingIds: z.array(meetingRef).nonempty().optional(),
  from: z.string().datetime().optional(),
  before: z.string().datetime().optional(),
  channelId: z.string().min(1).optional(),
  tags: z.array(z.string().min(1)).optional(),
  archive: z.enum(["active", "all", "archived"]).optional(),
});

const contextAccess = privateAskProcedure
  .input(
    z.object({
      meetingIds: contextSelections.min(1),
    }),
  )
  .query(async ({ ctx, input }) => {
    const guildId = input.serverId;
    await resolveAskRouteAccess(ctx, guildId);
    validateContext(guildId, input.meetingIds);
    const allowed: string[] = [];
    for (const selection of input.meetingIds) {
      const ref = askMeetingRef(guildId, selection);
      if (guildId === ALL_MEETINGS) {
        if (
          await readAccountAskMeeting(
            ctx.user.id,
            ref,
            ctx.meetingAccessContext,
          )
        )
          allowed.push(askMeetingKey(ref));
        continue;
      }
      const { id } = ref;
      const meeting = await getMeetingHistoryRepository().getStrong({
        guildId,
        channelId_timestamp: id,
      });
      if (!meeting || meeting.channelId_timestamp !== id) continue;
      const access = await ensureUserCanAccessMeeting({
        guildId,
        meeting,
        userId: ctx.user.id,
        purpose: "browse",
        accessContext: ctx.meetingAccessContext,
      });
      if (access) allowed.push(askMeetingKey(selection));
    }
    return allowed;
  });

function watchAskAccess(serverId: string, userId: string) {
  if (serverId === ALL_MEETINGS) return null;
  return watchGuildAccess(serverId, async () => {
    const reader = await resolveGuildReader(serverId, userId);
    return !!reader && reader.canBrowse;
  });
}

async function waitForAskUpdate(signal?: AbortSignal) {
  try {
    await delay(1000, undefined, { signal });
  } catch {
    if (!signal?.aborted) throw new Error("Ask stream interrupted");
  }
}

export const askRouter = router({
  contextAccess,
  searchMeetings: privateAskProcedure
    .input(
      z.object({
        query: z.string().min(1).max(2000),
        filters: searchFilters.optional(),
        pageSize: z.number().int().min(1).max(25).optional(),
        cursor: z.string().max(100000).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      await resolveAskRouteAccess(ctx, input.serverId);
      return searchMeetingsForUser(
        await resolveAskPrincipal(ctx.user.id, input.serverId),
        input,
      );
    }),
  startRun: privateAskProcedure
    .input(
      z.object({
        conversationId: z.string().min(1).max(128),
        requestId: z.string().min(1).max(128),
        question: z.string().trim().min(1).max(10000),
        timezone: z
          .string()
          .max(100)
          .refine((zone) => {
            try {
              new Intl.DateTimeFormat("en", { timeZone: zone });
              return true;
            } catch {
              return false;
            }
          }, "Invalid timezone")
          .optional(),
        contextMeetingIds: contextSelections.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await resolveAskRouteAccess(ctx, input.serverId);
      validateContext(input.serverId, input.contextMeetingIds);
      // Surface an expired Discord grant to the browser before the run detaches.
      if (input.serverId === ALL_MEETINGS) await portalCandidates(ctx.user.id);
      return startAskApplicationRun({
        ...input,
        userId: ctx.user.id,
        guildId: input.serverId,
      });
    }),
  getRunByRequest: privateAskProcedure
    .input(
      z.object({
        conversationId: z.string().min(1).max(128),
        requestId: z.string().min(1).max(128),
      }),
    )
    .query(async ({ ctx, input }) => {
      await resolveAskRouteAccess(ctx, input.serverId);
      return getAskApplicationRunByRequest({
        ...input,
        userId: ctx.user.id,
        guildId: input.serverId,
      });
    }),
  getRun: privateAskProcedure
    .input(runAddress)
    .query(async ({ ctx, input }) => {
      await resolveAskRouteAccess(ctx, input.serverId);
      return getAskApplicationRun({
        ...input,
        userId: ctx.user.id,
        guildId: input.serverId,
      });
    }),
  stopRun: privateAskProcedure
    .input(runAddress)
    .mutation(async ({ ctx, input }) => {
      await resolveAskRouteAccess(ctx, input.serverId);
      return stopAskApplicationRun({
        ...input,
        userId: ctx.user.id,
        guildId: input.serverId,
      });
    }),
  watchRun: privateAskProcedure
    .input(runAddress)
    .subscription(async function* ({ ctx, input, signal }) {
      const address = {
        ...input,
        userId: ctx.user.id,
        guildId: input.serverId,
      };
      const access = watchAskAccess(input.serverId, ctx.user.id);
      try {
        let version = "";
        while (!signal?.aborted) {
          if (access && !(await access.allowed()))
            throw new TRPCError({ code: "FORBIDDEN" });
          await resolveAskRouteAccess(ctx, input.serverId);
          // The subscription is consumed after the procedure returns its iterator.
          const snapshot = await ctx.withPortalDiscovery(() =>
            getAskApplicationRun(address),
          );
          if (access && !access.current())
            throw new TRPCError({ code: "FORBIDDEN" });
          const next = JSON.stringify(snapshot);
          if (next !== version) {
            version = next;
            yield snapshot;
          }
          if (!isAskRunActive(snapshot.status)) return;
          await waitForAskUpdate(signal);
        }
      } finally {
        access?.close();
      }
    }),
  references: privateAskProcedure.query(async ({ ctx, input }) => {
    await resolveAskRouteAccess(ctx, input.serverId);
    return readAskReferences(ctx, input.serverId);
  }),
  startingContext: privateAskProcedure.query(async ({ ctx, input }) => {
    await resolveAskRouteAccess(ctx, input.serverId);
    const principal = await resolveAskPrincipal(
      ctx.user.id,
      input.serverId,
      ctx.meetingAccessContext,
    );
    if (input.serverId !== ALL_MEETINGS)
      principal.scope = { kind: "guild", serverId: input.serverId };
    const page = await listMeetingsForUser(principal, {
      pageSize: 3,
      previewAccess: ctx.meetingAccessContext,
    });
    return {
      // A browse page is not a total-library count.
      coverage: page.coverage,
      meetings: page.meetings.map((meeting) => ({
        id: meeting.meeting.id,
        serverId:
          input.serverId === ALL_MEETINGS
            ? meeting.meeting.serverId
            : undefined,
        title: meeting.title,
        timestamp: meeting.startedAt,
      })),
    };
  }),
  settings,
  ask,
  listConversations,
  listSharedConversations,
  getConversation,
  getSharedConversation,
  getPublicConversation,
  rename,
  setVisibility,
  setArchived,
});
