import { auditMeetingAccess } from "../../services/meetingAccessAudit";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  listGuildRoles,
  listGuildChannels,
} from "../../services/discordService";
import { readGuildPrincipal } from "../../services/guildHistoryAuthorityService";
import {
  discordAccessId,
  policyRevision,
  accessRoles,
  readVoiceChannelReaders,
  listVoiceChannelReaders,
  readServerAccessPolicy,
  saveAccessPolicy,
  serverAccessSchema,
} from "../../services/serverAccessPolicy";
import { authedProcedure, router } from "../trpc";

const manager = authedProcedure
  .input(z.object({ serverId: discordAccessId }))
  .use(async ({ ctx, input, next }) => {
    const member = await readGuildPrincipal({
      guildId: input.serverId,
      userId: ctx.user.id,
    });
    if (member === null)
      throw new TRPCError({
        code: "SERVICE_UNAVAILABLE",
        message: "Cannot verify Discord permissions. Retry shortly.",
      });
    if (!member || !member.canManage)
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Manage Server is required.",
      });
    return next();
  });

export async function serverRoleOptions(guildId: string) {
  const roles = await listGuildRoles(guildId);
  return roles
    .filter((role) => role.id !== guildId)
    .map(({ id, name }) => ({ id, name: name ?? id }));
}

export async function verifyAccessRoles(guildId: string, ids: string[]) {
  if (!ids.length) return;
  const allowed = new Set(
    (await serverRoleOptions(guildId)).map((role) => role.id),
  );
  if (ids.some((id) => !allowed.has(id)))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Choose existing roles from this server.",
    });
}

function requireSaved<T>(result: T | null) {
  if (!result)
    throw new TRPCError({
      code: "CONFLICT",
      message: "Access changed. Refresh and review the latest settings.",
    });
  return result;
}

export const serverAccessRouter = router({
  get: manager.query(async ({ input }) => {
    const policy = await readServerAccessPolicy(input.serverId);
    if (!policy) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    return policy;
  }),
  channel: manager
    .input(z.object({ channelId: discordAccessId }))
    .query(async ({ input }) => {
      const current = await readVoiceChannelReaders(
        input.serverId,
        input.channelId,
      );
      if (!current) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      return current;
    }),
  saveChannel: manager
    .input(
      z.object({
        channelId: discordAccessId,
        revision: policyRevision,
        roleIds: accessRoles,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { channelId, serverId, revision, roleIds } = input;
      if (roleIds.length) {
        const channels = await listGuildChannels(serverId);
        if (
          !channels.some(
            (c) => c.id === channelId && (c.type === 2 || c.type === 13),
          )
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Choose an existing voice channel.",
          });
        await verifyAccessRoles(serverId, roleIds);
      }
      const before = await readVoiceChannelReaders(serverId, channelId);
      if (!before) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const result = await saveAccessPolicy(
        { scope: "channel", guildId: serverId, channelId },
        { revision, roleIds },
        ctx.user.id,
      );
      auditMeetingAccess({
        action: "channel_readers",
        actor: ctx.user.id,
        guildId: serverId,
        resource: channelId,
        before,
        after: result ?? undefined,
        channelRevision: result?.revision,
        outcome: result ? "saved" : "conflict",
      });
      return requireSaved(result);
    }),
  channels: manager.query(({ input }) =>
    listVoiceChannelReaders(input.serverId),
  ),
  roles: manager.query(({ input }) => serverRoleOptions(input.serverId)),
  save: manager
    .input(z.object({ policy: serverAccessSchema }))
    .mutation(async ({ input, ctx }) => {
      const { policy, serverId } = input;
      await verifyAccessRoles(
        serverId,
        [policy.portal, policy.channelAccess].flatMap((a) =>
          a.mode === "roles" ? a.roleIds : [],
        ),
      );
      const before = await readServerAccessPolicy(serverId);
      if (!before) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const result = await saveAccessPolicy(
        { scope: "server", guildId: serverId },
        policy,
        ctx.user.id,
      );
      auditMeetingAccess({
        action: "policy",
        actor: ctx.user.id,
        guildId: serverId,
        before,
        after: result ?? undefined,
        policyRevision: result?.revision,
        outcome: result ? "saved" : "conflict",
      });
      return requireSaved(result);
    }),
});
