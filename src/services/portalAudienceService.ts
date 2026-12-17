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
  const eligible: PortalGuild[] = [];
  const batchSize = 4;
  for (let start = 0; start < guilds.length; start += batchSize) {
    const batch = guilds.slice(start, start + batchSize);
    const results = await Promise.all(
      batch.map(async (guild) => {
        const reader = await resolveGuildReader(guild.id, userId, context);
        if (!reader) return;
        const {
          canBrowse,
          member: { canManage },
        } = reader;
        return {
          id: guild.id,
          name: guild.name,
          icon: guild.icon,
          canManage,
          canBrowse,
        };
      }),
    );
    for (const guild of results) if (guild) eligible.push(guild);
  }
  return eligible;
}
