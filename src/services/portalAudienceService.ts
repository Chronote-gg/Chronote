import { mapWithConcurrency } from "../utils/mapWithConcurrency";
import {
  resolveGuildReader,
  type MeetingAccessContext,
} from "./guildReaderService";

type GuildCandidate = { id: string; name: string; icon?: string | null };
type PortalGuild = GuildCandidate & { canManage: boolean; canBrowse: boolean };

export async function discoverPortalGuilds(
  guilds: GuildCandidate[],
  userId: string,
  scope: "settings" | "browse",
  context: MeetingAccessContext = new Map(),
): Promise<PortalGuild[]> {
  const memberships = await resolvePortalMemberships(guilds, userId, context);
  return memberships.filter(
    ({ canBrowse, canManage }) =>
      canBrowse || (scope === "settings" && canManage),
  );
}

// Personal grants use current membership. Never use the unfiltered list for server navigation.
export async function resolvePortalMemberships(
  guilds: GuildCandidate[],
  userId: string,
  context: MeetingAccessContext = new Map(),
): Promise<PortalGuild[]> {
  const memberships = await mapWithConcurrency(guilds, 4, async (guild) => {
    const reader = await resolveGuildReader(guild.id, userId, context);
    if (!reader) return;
    return {
      id: guild.id,
      name: guild.name,
      icon: guild.icon,
      canManage: reader.member.canManage,
      canBrowse: reader.canBrowse,
    };
  });
  return memberships.filter((membership) => membership !== undefined);
}
