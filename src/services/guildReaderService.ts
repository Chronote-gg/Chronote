import {
  readGuildPrincipal,
  type GuildPrincipal,
} from "./guildHistoryAuthorityService";
import { listGuildChannels } from "./discordService";
import {
  audienceMatches,
  readServerAccessPolicy,
  readVoiceChannelReaders,
  type ServerAccessPolicy,
  type VoiceChannelReaders,
} from "./serverAccessPolicy";
import type { DiscordChannel } from "../repositories/types";

export type GuildReader = {
  member: GuildPrincipal;
  policy: ServerAccessPolicy;
  canBrowse: boolean;
  channels: () => Promise<DiscordChannel[] | null>;
  voiceReaders: (channelId: string) => Promise<VoiceChannelReaders | null>;
};

export type MeetingAccessContext = Map<
  string,
  Promise<GuildReader | false | null>
>;

async function resolveReader(
  guildId: string,
  userId: string,
): Promise<GuildReader | false | null> {
  const member = await readGuildPrincipal({ guildId, userId });
  if (!member) return member;
  const policy = await readServerAccessPolicy(guildId);
  if (!policy) return null;
  const grants = new Map<string, Promise<VoiceChannelReaders | null>>();
  let channels: Promise<DiscordChannel[] | null> | undefined;
  return {
    member,
    policy,
    canBrowse:
      Boolean(member.authority) ||
      audienceMatches(policy.portal, member.roleIds),
    channels: () => (channels ??= listGuildChannels(guildId).catch(() => null)),
    voiceReaders: (channelId) => {
      const existing = grants.get(channelId);
      if (existing) return existing;
      const value = readVoiceChannelReaders(guildId, channelId);
      grants.set(channelId, value);
      return value;
    },
  };
}

// Callers create one context per request, never per login or long-lived connection.
export function resolveGuildReader(
  guildId: string,
  userId: string,
  context?: MeetingAccessContext,
) {
  const key = JSON.stringify([guildId, userId]);
  const existing = context?.get(key);
  if (existing) return existing;
  const pending = resolveReader(guildId, userId);
  context?.set(key, pending);
  return pending;
}
