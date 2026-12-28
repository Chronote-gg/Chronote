/** @jest-environment node */
import { currentMember } from "../../src/testSupport/meetingReader";
jest.mock("../../src/services/guildHistoryAuthorityService", () => ({
  readGuildPrincipal: async () => currentMember(),
}));
import { createRouterMeeting } from "./meetingsRouter.fixture";
import { listGuildChannelsCached } from "../../src/services/discordCacheService";
import {
  ensureBotInGuild,
  ensureManageGuildWithUserToken,
  ensureUserInGuild,
} from "../../src/services/guildAccessService";
import { ensureUserCanAccessMeeting } from "../../src/services/meetingAccessService";
import { listRecentMeetingsForGuildService } from "../../src/services/meetingHistoryService";
import { CONFIG_KEYS } from "../../src/config/keys";
import { setConfigOverrideForScope } from "../../src/services/configOverridesService";
import { resetMockStore } from "../../src/repositories/mockStore";
import { buildCaller } from "../utils/trpcCaller";

const serverId = "guild-1";
const request = () => buildCaller().ask.references({ serverId });
const list = jest.mocked(listRecentMeetingsForGuildService);
const canRead = jest.mocked(ensureUserCanAccessMeeting);

beforeEach(() => {
  resetMockStore();
  jest.resetAllMocks();
  jest.mocked(ensureUserInGuild).mockResolvedValue(true);
  jest.mocked(ensureManageGuildWithUserToken).mockResolvedValue(true);
  jest.mocked(ensureBotInGuild).mockResolvedValue(true);
  jest.mocked(listGuildChannelsCached).mockResolvedValue([
    { id: "channel-1", name: "team", type: 2 },
    { id: "channel-2", name: "private", type: 2 },
    { id: "channel-3", name: "unrelated", type: 2 },
  ]);
  list.mockResolvedValue([
    createRouterMeeting({
      attendees: ["Example A", "Example B", "<@100000000000000001>", "Unknown"],
    }),
    createRouterMeeting({ channelId: "channel-2", attendees: ["Hidden"] }),
    createRouterMeeting({ attendees: ["Example B", "Example C"] }),
  ]);
});

test("returns unique channel and attendee labels only from readable meetings", async () => {
  canRead
    .mockResolvedValue(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  await expect(request()).resolves.toEqual({
    channels: ["team"],
    people: ["Example A", "Example B", "Example C"],
  });
  expect(list).toHaveBeenCalledWith(
    serverId,
    25,
    expect.objectContaining({ confirmCurrent: true }),
  );
  expect(canRead).toHaveBeenCalledTimes(3);
  expect(canRead).toHaveBeenCalledWith(
    expect.objectContaining({ purpose: "browse", guildId: serverId }),
  );
});

test("a rate limit cannot return a partial set of suggestions", async () => {
  canRead.mockResolvedValueOnce(true).mockResolvedValueOnce(null);
  await expect(request()).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
});

test("a member without Ask access gets no suggestions or meeting reads", async () => {
  await setConfigOverrideForScope(
    { scope: "server", guildId: serverId },
    CONFIG_KEYS.ask.membersEnabled,
    false,
    "manager",
  );
  jest.mocked(ensureManageGuildWithUserToken).mockResolvedValue(false);
  await expect(request()).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(list).not.toHaveBeenCalled();
});

test("signed out callers cannot enumerate attendees", async () => {
  await expect(
    buildCaller(null).ask.references({ serverId }),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(list).not.toHaveBeenCalled();
});
