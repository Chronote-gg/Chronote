import { currentMember } from "../../src/testSupport/meetingReader";
jest.mock("../../src/services/guildHistoryAuthorityService", () => ({
  readGuildPrincipal: jest.fn(),
}));
import { CONFIG_KEYS } from "../../src/config/keys";
import { getConfigOverridesRepository } from "../../src/repositories/configOverridesRepository";
import { resetMockStore } from "../../src/repositories/mockStore";
import { resolveAttendeeAccessEnabled } from "../../src/services/attendeeAccessSetting";
import { setConfigOverrideForScope } from "../../src/services/configOverridesService";
import { readGuildPrincipal } from "../../src/services/guildHistoryAuthorityService";
import {
  ensureUserCanConnectChannel,
  ensureUserCanReadChannelHistory,
} from "../../src/services/discordPermissionsService";
import { checkUserMeetingAccess } from "../../src/services/meetingAccessService";
import { resolveMcpMeetingAccessContext } from "../../src/services/mcpMeetingAccess";

jest.mock("../../src/services/discordPermissionsService", () => ({
  ensureUserCanConnectChannel: jest.fn(async () => false),
  ensureUserCanReadChannelHistory: jest.fn(async () => false),
}));

const meeting = {
  guildId: "guild-1",
  channelId: "deleted-channel",
  participants: [{ id: "attendee-1", username: "Attendee" }],
};

beforeEach(() => {
  resetMockStore();
  jest.clearAllMocks();
  jest.mocked(readGuildPrincipal).mockResolvedValue(currentMember());
});

test("recorded attendees retain access by default after channel access disappears", async () => {
  const attendeeOverrideEnabled = await resolveAttendeeAccessEnabled("guild-1");
  expect(attendeeOverrideEnabled).toBe(true);
  await expect(
    checkUserMeetingAccess({
      purpose: "browse",
      guildId: "guild-1",
      userId: "attendee-1",
      meeting,
    }),
  ).resolves.toEqual({ allowed: true, via: "attendee", scope: "server" });
  expect(ensureUserCanConnectChannel).not.toHaveBeenCalled();
  expect(ensureUserCanReadChannelHistory).not.toHaveBeenCalled();
});

test("an explicit server opt-out grants no implicit channel access", async () => {
  await setConfigOverrideForScope(
    { scope: "server", guildId: "guild-1" },
    CONFIG_KEYS.meetings.attendeeAccessEnabled,
    false,
    "admin-1",
  );
  const attendeeOverrideEnabled = await resolveAttendeeAccessEnabled("guild-1");
  expect(attendeeOverrideEnabled).toBe(false);
  await expect(
    checkUserMeetingAccess({
      purpose: "browse",
      guildId: "guild-1",
      userId: "attendee-1",
      meeting,
    }),
  ).resolves.toEqual({ allowed: false, missing: [] });
});

test("the default does not grant attendee access to someone who did not attend", async () => {
  await expect(
    checkUserMeetingAccess({
      purpose: "browse",
      guildId: "guild-1",
      userId: "other-user",
      meeting,
    }),
  ).resolves.toEqual({ allowed: false, missing: [] });
});

test("restricted MCP tokens never receive the attendee override", async () => {
  await expect(
    resolveMcpMeetingAccessContext("guild-1", "attendee-1", {
      restricted: true,
    }),
  ).resolves.toEqual({
    restricted: true,
    accessContext: expect.any(Map),
  });
  expect(readGuildPrincipal).toHaveBeenCalledWith({
    guildId: "guild-1",
    userId: "attendee-1",
  });
});

test("MCP still checks guild membership before resolving attendee access", async () => {
  jest.mocked(readGuildPrincipal).mockResolvedValueOnce(false);
  await expect(
    resolveMcpMeetingAccessContext("guild-1", "attendee-1"),
  ).rejects.toMatchObject({ code: "forbidden" });
});

test("unavailable access settings cannot grant attendance", async () => {
  const read = jest
    .spyOn(getConfigOverridesRepository(), "get")
    .mockRejectedValue(new Error("Unavailable"));
  try {
    await expect(resolveAttendeeAccessEnabled("guild-1")).resolves.toBe(false);
  } finally {
    read.mockRestore();
  }
});
