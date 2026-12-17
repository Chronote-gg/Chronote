/** @jest-environment node */
import { history } from "../fixtures/meetingHistory";
import { getMeetingHistoryRepository } from "../../src/repositories/meetingHistoryRepository";
import type { Request, Response } from "express";
import { CONFIG_KEYS } from "../../src/config/keys";
import { getMockUser, resetMockStore } from "../../src/repositories/mockStore";
import { readGuildPrincipal } from "../../src/services/guildHistoryAuthorityService";
import { ensureGuildAdministratorWithUserToken } from "../../src/services/guildAccessService";
import { currentMember } from "../../src/testSupport/meetingReader";
import { appRouter } from "../../src/trpc/router";
import * as appConfig from "../../src/services/appConfigService";
import { resolveServerMeetingArtifactAccess } from "../../src/services/meetingArtifactAccessService";
import { setConfigOverrideForScope } from "../../src/services/configOverridesService";

jest.mock("../../src/services/guildHistoryAuthorityService", () => ({
  readGuildPrincipal: jest.fn(),
}));

const serverId = "distribution";
const input = { serverId };
const user = getMockUser();
function createCaller() {
  const session = {
    manageGuildCache: { [serverId]: { allowed: true, fetchedAt: Date.now() } },
    userGuilds: [{ id: serverId, name: "Test", permissions: "8" }],
    userGuildsFetchedAt: Date.now(),
  };
  const req = { session } as unknown as Request;
  return {
    caller: appRouter.createCaller({
      req,
      res: { setHeader: jest.fn() } as unknown as Response,
      user,
    }),
    session: req.session,
  };
}
beforeEach(() => {
  resetMockStore();
  jest.mocked(readGuildPrincipal).mockResolvedValue(currentMember());
});
afterEach(() => jest.restoreAllMocks());

test("a demoted member cannot reuse positive session decisions to change or clear distribution controls", async () => {
  const { caller, session } = createCaller();
  const key = CONFIG_KEYS.meetings.transcriptAccessEnabled;
  await expect(
    caller.config.setServerOverride({ serverId, key, value: true }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    caller.config.clearServerOverride({ serverId, key }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    ensureGuildAdministratorWithUserToken(user.accessToken, serverId, {
      session,
      userId: user.id,
    }),
  ).resolves.toBe(false);
});
test("a demoted manager loses management-only Ask access while retaining portal access", async () => {
  const { caller } = createCaller();
  await setConfigOverrideForScope(
    { scope: "server", guildId: serverId },
    CONFIG_KEYS.ask.membersEnabled,
    false,
    user.id,
  );
  await expect(caller.ask.listConversations(input)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
test("unverifiable authority never falls back to an earlier session decision", async () => {
  const { caller } = createCaller();
  jest.mocked(readGuildPrincipal).mockResolvedValue(null);
  await expect(
    caller.config.clearServerOverride({
      serverId,
      key: CONFIG_KEYS.ask.sharingPolicy,
    }),
  ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
});
test("the first read after a manager switches off sharing and artifacts sees all new limits", async () => {
  const { caller } = createCaller();
  jest
    .mocked(readGuildPrincipal)
    .mockResolvedValue({ ...currentMember(), canManage: true });
  await expect(caller.meetingShares.settings(input)).resolves.toMatchObject({
    meetingSharingPolicy: "server",
  });
  await expect(caller.ask.settings(input)).resolves.toMatchObject({
    askSharingPolicy: "server",
  });
  await expect(resolveServerMeetingArtifactAccess(serverId)).resolves.toEqual({
    transcriptAccessEnabled: true,
    audioAccessEnabled: true,
  });
  for (const key of [
    CONFIG_KEYS.ask.sharingPolicy,
    CONFIG_KEYS.meetings.sharingPolicy,
  ])
    await caller.config.setServerOverride({ serverId, key, value: "off" });
  for (const key of [
    CONFIG_KEYS.meetings.transcriptAccessEnabled,
    CONFIG_KEYS.meetings.audioAccessEnabled,
  ])
    await caller.config.setServerOverride({ serverId, key, value: false });
  await expect(caller.meetingShares.settings(input)).resolves.toMatchObject({
    meetingSharingPolicy: "off",
  });
  await expect(caller.ask.settings(input)).resolves.toMatchObject({
    askSharingPolicy: "off",
  });
  await expect(resolveServerMeetingArtifactAccess(serverId)).resolves.toEqual({
    transcriptAccessEnabled: false,
    audioAccessEnabled: false,
  });
});
test("a cold failed global poll cannot turn on server or Ask sharing", async () => {
  const { caller } = createCaller();
  jest
    .spyOn(appConfig, "getGlobalConfigValues")
    .mockImplementation(async (options) => {
      if (options?.strict) throw new Error("Configuration unavailable");
      return {};
    });
  await expect(caller.meetingShares.settings(input)).rejects.toThrow(
    "Configuration unavailable",
  );
  await expect(caller.ask.settings(input)).rejects.toThrow(
    "Configuration unavailable",
  );
  await expect(resolveServerMeetingArtifactAccess(serverId)).resolves.toEqual({
    transcriptAccessEnabled: false,
    audioAccessEnabled: false,
  });
});

test("Ask rechecks up to three selected IDs under ordinary portal access without returning titles or notes", async () => {
  const { caller } = createCaller();
  jest
    .spyOn(getMeetingHistoryRepository(), "getStrong")
    .mockImplementation(async ({ channelId_timestamp: id }) => {
      if (id === "gone") return undefined;
      return {
        ...history,
        channelId_timestamp: id,
        guildId: serverId,
        restrictedUserIds: id === "allowed" ? [user.id] : [],
        meetingName: "private title",
        notes: "private notes",
      };
    });
  const request = { serverId, meetingIds: ["allowed", "denied", "gone"] };
  await expect(caller.ask.contextAccess(request)).resolves.toEqual(["allowed"]);
  jest.mocked(readGuildPrincipal).mockResolvedValue(false);
  await expect(caller.ask.contextAccess(request)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
