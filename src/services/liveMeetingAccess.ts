import type { ActiveMeetingLease } from "../types/db";
import { resolveGuildReader } from "./guildReaderService";
import {
  ensureUserCanConnectChannel,
  ensureUserCanReadChannelHistory,
} from "./discordPermissionsService";

type LiveChannels = Pick<
  ActiveMeetingLease,
  "guildId" | "voiceChannelId" | "textChannelId"
>;

// Worker execution and each subsequent delivery are separate authorization decisions.
export async function canReadLiveMeetingChannels(
  userId: string,
  { guildId, voiceChannelId, textChannelId }: LiveChannels,
) {
  const reader = await resolveGuildReader(guildId, userId);
  if (!reader || !reader.canBrowse || reader.member.bot) return false;
  const channels = await reader.channels();
  if (!channels) return false;
  const { authority, roles, roleIds } = reader.member;
  if (authority)
    return (
      channels.some(
        (c) => c.id === voiceChannelId && (c.type === 2 || c.type === 13),
      ) && channels.some((c) => c.id === textChannelId)
    );
  const options = { guildId, userId, snapshot: { channels, roles, roleIds } };
  if (
    !(await ensureUserCanConnectChannel({
      ...options,
      channelId: voiceChannelId,
    }))
  )
    return false;
  return (
    (await ensureUserCanReadChannelHistory({
      ...options,
      channelId: textChannelId,
    })) === true
  );
}
