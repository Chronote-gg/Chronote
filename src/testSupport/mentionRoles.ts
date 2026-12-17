import { jest } from "@jest/globals";

export const GUILD_ID = "100000000000000001";
export const USER_ID = "200000000000000001";
export const ROLE_ID = "300000000000000001";

export type GuildRoleLookup = jest.Mock<
  (guildId: string) => Promise<unknown[]>
>;

export function mockMentionRoles(listGuildRolesCached: GuildRoleLookup) {
  jest.resetModules();
  jest.doMock("../services/discordCacheService", () => ({
    listGuildRolesCached,
  }));
}
