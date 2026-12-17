/** @jest-environment node */
import { discoverPortalGuilds } from "../../src/services/portalAudienceService";
import { readGuildPrincipal } from "../../src/services/guildHistoryAuthorityService";
import { currentMember } from "../../src/testSupport/meetingReader";
import { resetMockStore } from "../../src/repositories/mockStore";
import { saveAccessPolicy } from "../../src/services/serverAccessPolicy";

jest.mock("../../src/services/guildHistoryAuthorityService", () => ({
  readGuildPrincipal: jest.fn(),
}));
const role = "100000000000000003";
const user = "100000000000000004";
const guilds = [
  { id: "hidden", name: "Restricted" },
  { id: "open", name: "Library" },
  { id: "left", name: "Previous" },
];
const closed = guilds[0];
const visible = guilds[1];
const lookup = jest.mocked(readGuildPrincipal);
beforeEach(async () => {
  resetMockStore();
  jest.resetAllMocks();
  await saveAccessPolicy(
    { scope: "server", guildId: closed.id },
    {
      revision: 0,
      portal: { mode: "roles", roleIds: [role] },
      attendees: true,
      channelAccess: { mode: "off" },
    },
    user,
  );
});
test("a settings-only manager stays out of the library and stale membership cannot restore an old server", async () => {
  lookup.mockImplementation(async ({ guildId }) => {
    if (guildId === "left") return false;
    return { ...currentMember(), canManage: guildId === closed.id };
  });
  await expect(discoverPortalGuilds(guilds, user, "settings")).resolves.toEqual(
    [
      { ...closed, canManage: true, canBrowse: false },
      { ...visible, canManage: false, canBrowse: true },
    ],
  );
  await expect(discoverPortalGuilds(guilds, user, "browse")).resolves.toEqual([
    { ...visible, canManage: false, canBrowse: true },
  ]);
});
test("the next discovery request honors a role change, departure, or unverifiable proof", async () => {
  const server = [closed];
  for (const proof of [
    currentMember("guild_owner"),
    currentMember("guild_administrator"),
    { ...currentMember(), roleIds: [role] },
  ]) {
    lookup.mockResolvedValueOnce(proof);
    await expect(
      discoverPortalGuilds(server, user, "browse"),
    ).resolves.toHaveLength(1);
  }
  for (const proof of [currentMember(), null, false] as const) {
    lookup.mockResolvedValueOnce(proof);
    await expect(discoverPortalGuilds(server, user, "browse")).resolves.toEqual(
      [],
    );
  }
});
