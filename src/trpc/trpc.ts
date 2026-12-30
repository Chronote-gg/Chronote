import { randomUUID } from "node:crypto";
import { runRuntimeApiOperation } from "../services/runtimeApiOperationService";
import { initTRPC, TRPCError } from "@trpc/server";
import type { TrpcContext } from "./context";
import {
  getPermissionReason,
  requireGuildId,
  requireManageGuild,
  PERMISSION_REASONS,
} from "./permissions";
import type { MeetingAccessContext } from "../services/guildReaderService";
import { isSuperAdmin } from "../services/adminAccessService";
import { captureEvent } from "../services/analyticsService";
import {
  QUERY_TIMING_SAMPLE_RATE,
  RESPONSE_TIME_EVENT,
  startResponseTimer,
  timedProcedures,
} from "../utils/responseTiming";

const t = initTRPC.context<TrpcContext>().create({
  errorFormatter({ shape, error }) {
    const reason = getPermissionReason(error.cause);
    const message =
      error.code === "INTERNAL_SERVER_ERROR"
        ? "Unexpected error. Please try again."
        : shape.message;
    return {
      ...shape,
      message,
      data: {
        ...shape.data,
        reason,
      },
    };
  },
});

const isAuthed = t.middleware(({ ctx, next }) => {
  if (!ctx.user || !ctx.user.accessToken) {
    throw new TRPCError({ code: "UNAUTHORIZED" });
  }
  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
});

const isManageGuild = t.middleware(
  async ({ ctx, input, getRawInput, next }) => {
    if (!ctx.user?.accessToken) {
      throw new TRPCError({ code: "UNAUTHORIZED" });
    }
    const resolvedInput = input ?? (await getRawInput());
    const guildId = requireGuildId(resolvedInput);
    await requireManageGuild({
      accessToken: ctx.user.accessToken,
      guildId,
      userId: ctx.user.id,
      session: ctx.req.session,
    });
    return next();
  },
);

const isGuildMember = t.middleware(
  async ({ ctx, input, getRawInput, next }) => {
    if (!ctx.user?.accessToken) {
      throw new TRPCError({ code: "UNAUTHORIZED" });
    }
    const resolvedInput = input ?? (await getRawInput());
    const guildId = requireGuildId(resolvedInput);
    const meetingAccessContext = await requireGuildBrowse(ctx.user.id, guildId);
    return next({ ctx: { meetingAccessContext } });
  },
);

export async function requireGuildBrowse(userId: string, guildId: string) {
  const { resolveGuildReader } = await import("../services/guildReaderService");
  const meetingAccessContext: MeetingAccessContext = new Map();
  const reader = await resolveGuildReader(
    guildId,
    userId,
    meetingAccessContext,
  );
  if (reader === null) {
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Discord rate limited. Please retry.",
      cause: { reason: PERMISSION_REASONS.discordRateLimited },
    });
  }
  if (!reader || !reader.canBrowse) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Server portal access required",
      cause: { reason: PERMISSION_REASONS.guildMemberRequired },
    });
  }
  return meetingAccessContext;
}

const isSuperAdminAccess = t.middleware(({ ctx, next }) => {
  if (!isSuperAdmin(ctx.user?.id)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Super admin access required",
      cause: { reason: PERMISSION_REASONS.superAdminRequired },
    });
  }
  return next();
});

const timeProcedure = t.middleware(
  async ({ ctx, path, signal, type, next }) => {
    const userId = ctx.user?.id;
    if (
      !userId ||
      !ctx.req?.method ||
      ctx.req.headers.dnt === "1" ||
      !timedProcedures.has(path)
    )
      return next();
    const finish = startResponseTimer(
      { layer: "server", operation: path, view: "api" },
      (properties) => captureEvent(RESPONSE_TIME_EVENT, { userId, properties }),
      type === "query" ? QUERY_TIMING_SAMPLE_RATE : 1,
    );
    const result = await next();
    finish(signal?.aborted ? "cancelled" : result.ok ? "success" : "error");
    return result;
  },
);

export const router = t.router;
export const publicProcedure = t.procedure.use(timeProcedure);
export const authedProcedure = publicProcedure.use(isAuthed);
export const correctionProcedure = authedProcedure.use(({ next, path }) =>
  runRuntimeApiOperation(`api:${path}:${randomUUID()}`, (operation) =>
    next({ ctx: { operation } }),
  ),
);
export const manageGuildProcedure = authedProcedure.use(isManageGuild);
export const guildMemberProcedure = authedProcedure.use(isGuildMember);
export const superAdminProcedure = authedProcedure.use(isSuperAdminAccess);
