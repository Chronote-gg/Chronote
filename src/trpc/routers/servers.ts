import { getPortalCandidates } from "../portalDiscoveryProcedure";
import { discoverPortalGuilds } from "../../services/portalAudienceService";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { requireBotInGuild } from "./ensureBotPresence";
import { isDiscordApiError } from "../../services/discordService";
import {
  getGuildMemberCached,
  listGuildChannelsCached,
  listGuildRolesCached,
} from "../../services/discordCacheService";
import type {
  DiscordChannel,
  DiscordPermissionOverwrite,
  DiscordRole,
} from "../../repositories/types";
import { config } from "../../services/configService";
import { authedProcedure, manageGuildProcedure, router } from "../trpc";

const createRateLimitError = () =>
  new TRPCError({
    code: "TOO_MANY_REQUESTS",
    message: "Discord rate limited. Please retry.",
  });

const createBadGatewayError = (message: string) =>
  new TRPCError({
    code: "BAD_GATEWAY",
    message,
  });

const fetchGuildChannels = async (serverId: string) => {
  try {
    return await listGuildChannelsCached(serverId);
  } catch (err) {
    if (isDiscordApiError(err) && err.status === 429) {
      throw createRateLimitError();
    }
    throw createBadGatewayError("Unable to fetch guild channels");
  }
};

const fetchPermissionSnapshot = async (serverId: string, botUserId: string) => {
  try {
    const roles = await listGuildRolesCached(serverId);
    const botMember = await getGuildMemberCached(serverId, botUserId);
    return buildPermissionSnapshot(roles, botMember.roles ?? [], serverId);
  } catch (err) {
    if (isDiscordApiError(err) && err.status === 429) {
      throw createRateLimitError();
    }
    if (isDiscordApiError(err) && err.status === 403) {
      return null;
    }
    throw createBadGatewayError("Unable to fetch bot permissions");
  }
};

const listEligible = authedProcedure.query(async ({ ctx }) => {
  const candidates = await getPortalCandidates(ctx.user, ctx.req.session);
  return {
    guilds: await discoverPortalGuilds(candidates, ctx.user.id, "settings"),
  };
});

const channels = manageGuildProcedure
  .input(z.object({ serverId: z.string() }))
  .query(async ({ input }) => {
    const { serverId } = input;
    await requireBotInGuild(serverId);

    const channels = await fetchGuildChannels(serverId);
    const botUserId = config.discord.clientId || "mock-bot";
    const permissionSnapshot = await fetchPermissionSnapshot(
      serverId,
      botUserId,
    );
    const voiceTypes = new Set([2, 13]);
    const textTypes = new Set([0, 5]);
    const byPosition = (a: { position?: number }, b: { position?: number }) =>
      (a.position ?? 0) - (b.position ?? 0);
    const voiceChannels = channels
      .filter((channel) => voiceTypes.has(channel.type))
      .sort(byPosition)
      .map((channel) => ({
        id: channel.id,
        name: channel.name,
        ...(permissionSnapshot
          ? describeChannelAccess(
              channel,
              permissionSnapshot,
              serverId,
              botUserId,
              "voice",
            )
          : { botAccess: true, missingPermissions: [] as string[] }),
      }));
    const textChannels = channels
      .filter((channel) => textTypes.has(channel.type))
      .sort(byPosition)
      .map((channel) => ({
        id: channel.id,
        name: channel.name,
        ...(permissionSnapshot
          ? describeChannelAccess(
              channel,
              permissionSnapshot,
              serverId,
              botUserId,
              "text",
            )
          : { botAccess: true, missingPermissions: [] as string[] }),
      }));

    return { voiceChannels, textChannels };
  });

export const serversRouter = router({
  listEligible,
  channels,
});

type PermissionSnapshot = {
  basePermissions: bigint;
  roleIds: Set<string>;
};

const ADMINISTRATOR = 1n << 3n;
const VIEW_CHANNEL = 1n << 10n;
const SEND_MESSAGES = 1n << 11n;
const CONNECT = 1n << 20n;

const permissionBits = {
  view: VIEW_CHANNEL,
  send: SEND_MESSAGES,
  connect: CONNECT,
};

const buildPermissionSnapshot = (
  roles: DiscordRole[],
  memberRoles: string[],
  guildId: string,
): PermissionSnapshot => {
  const rolePermissions = new Map<string, bigint>();
  roles.forEach((role) => {
    const raw = role.permissions || "0";
    rolePermissions.set(role.id, BigInt(raw));
  });
  const basePermissions = computeBasePermissions(
    rolePermissions,
    memberRoles,
    guildId,
  );
  return {
    basePermissions,
    roleIds: new Set(memberRoles),
  };
};

const computeBasePermissions = (
  rolePermissions: Map<string, bigint>,
  memberRoles: string[],
  guildId: string,
) => {
  const everyone = rolePermissions.get(guildId) ?? 0n;
  const combined = memberRoles.reduce(
    (total, roleId) => total | (rolePermissions.get(roleId) ?? 0n),
    everyone,
  );
  return combined;
};

const applyOverwrites = (
  base: bigint,
  overwrites: DiscordPermissionOverwrite[],
  guildId: string,
  memberId: string,
  roleIds: Set<string>,
) => {
  let permissions = base;
  const everyoneOverwrite = overwrites.find(
    (overwrite) => overwrite.id === guildId,
  );
  if (everyoneOverwrite) {
    permissions = applyAllowDeny(permissions, everyoneOverwrite);
  }

  const roleOverwrites = overwrites.filter((overwrite) =>
    roleIds.has(overwrite.id),
  );
  if (roleOverwrites.length > 0) {
    const combined = roleOverwrites.reduce(
      (acc, overwrite) => ({
        allow: acc.allow | BigInt(overwrite.allow ?? "0"),
        deny: acc.deny | BigInt(overwrite.deny ?? "0"),
      }),
      { allow: 0n, deny: 0n },
    );
    permissions = applyAllowDeny(permissions, {
      id: "roles",
      type: 0,
      allow: combined.allow.toString(),
      deny: combined.deny.toString(),
    });
  }

  const memberOverwrite = overwrites.find(
    (overwrite) => overwrite.id === memberId,
  );
  if (memberOverwrite) {
    permissions = applyAllowDeny(permissions, memberOverwrite);
  }

  return permissions;
};

const applyAllowDeny = (
  permissions: bigint,
  overwrite: DiscordPermissionOverwrite,
) => {
  const deny = BigInt(overwrite.deny ?? "0");
  const allow = BigInt(overwrite.allow ?? "0");
  let next = permissions;
  next &= ~deny;
  next |= allow;
  return next;
};

const describeChannelAccess = (
  channel: DiscordChannel,
  snapshot: PermissionSnapshot,
  guildId: string,
  memberId: string,
  kind: "voice" | "text",
) => {
  const overwrites = channel.permission_overwrites ?? [];
  let permissions = snapshot.basePermissions;
  if ((permissions & ADMINISTRATOR) === ADMINISTRATOR) {
    return { botAccess: true, missingPermissions: [] as string[] };
  }
  permissions = applyOverwrites(
    permissions,
    overwrites,
    guildId,
    memberId,
    snapshot.roleIds,
  );
  const required =
    kind === "voice"
      ? [
          { bit: permissionBits.view, label: "View Channel" },
          { bit: permissionBits.connect, label: "Connect" },
        ]
      : [
          { bit: permissionBits.view, label: "View Channel" },
          { bit: permissionBits.send, label: "Send Messages" },
        ];
  const missing = required
    .filter((perm) => (permissions & perm.bit) !== perm.bit)
    .map((perm) => perm.label);
  return { botAccess: missing.length === 0, missingPermissions: missing };
};
