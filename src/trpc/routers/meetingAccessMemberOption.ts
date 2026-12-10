import type { DiscordGuildMember } from "../../repositories/types";

export function discordMemberOption(
  guildId: string,
  member: DiscordGuildMember,
) {
  const { user } = member;
  if (!user || user.bot) return undefined;
  const hash = member.avatar ?? user.avatar;
  const avatarPath = member.avatar
    ? `guilds/${guildId}/users/${user.id}/avatars`
    : `avatars/${user.id}`;
  const extension = hash?.startsWith("a_") ? "gif" : "webp";
  return {
    id: user.id,
    label: member.nick || user.global_name || user.username || user.id,
    username: user.username,
    avatarUrl: hash
      ? `https://cdn.discordapp.com/${avatarPath}/${hash}.${extension}?size=64`
      : undefined,
  };
}
