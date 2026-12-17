import {
  currentMember,
  channelPolicy,
} from "../../src/testSupport/meetingReader";
import { readServerAccessPolicy } from "../../src/services/serverAccessPolicy";
jest.mock("../../src/services/serverAccessPolicy", () => ({
  ...jest.requireActual<object>("../../src/services/serverAccessPolicy"),
  readServerAccessPolicy: jest.fn(),
}));
jest.mock("../../src/services/discordService", () => ({
  listGuildChannels: async () => [],
}));
import { readGuildPrincipal } from "../../src/services/guildHistoryAuthorityService";
import {
  ensureUserCanConnectChannel,
  ensureUserCanReadChannelHistory,
} from "../../src/services/discordPermissionsService";
import {
  checkUserMeetingAccess,
  ensureUserCanAccessMeeting,
} from "../../src/services/meetingAccessService";

jest.mock("../../src/services/discordPermissionsService", () => ({
  ensureUserCanConnectChannel: jest.fn(),
  ensureUserCanReadChannelHistory: jest.fn(),
}));

jest.mock("../../src/services/guildHistoryAuthorityService", () => ({
  readGuildPrincipal: jest.fn(),
}));

type Meeting = Parameters<typeof checkUserMeetingAccess>[0]["meeting"];

const buildMeeting = (overrides: Partial<Meeting> = {}): Meeting => ({
  guildId: "guild-1",
  channelId: "voice-1",
  channelId_timestamp: "voice-1#2025-01-01T00:00:00.000Z",
  notesChannelId: "text-1",
  textChannelId: "text-1",
  participants: [],
  ...overrides,
});

const checkRecordedAttendee = () =>
  checkUserMeetingAccess({
    purpose: "browse",
    guildId: "guild-1",
    meeting: buildMeeting({
      participants: [{ id: "user-1", username: "Tester" }],
    }),
    userId: "user-1",
  });

describe("meetingAccessService", () => {
  const mockedEnsureUserCanConnectChannel = jest.mocked(
    ensureUserCanConnectChannel,
  );
  const mockedEnsureUserCanReadChannelHistory = jest.mocked(
    ensureUserCanReadChannelHistory,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(readServerAccessPolicy).mockResolvedValue(channelPolicy);
    jest.mocked(readGuildPrincipal).mockResolvedValue(currentMember());
    mockedEnsureUserCanConnectChannel.mockResolvedValue(true);
    mockedEnsureUserCanReadChannelHistory.mockResolvedValue(true);
  });

  test("allows attendees when override enabled", async () => {
    const result = await checkRecordedAttendee();

    expect(result).toMatchObject({ allowed: true, via: "attendee" });
    expect(mockedEnsureUserCanConnectChannel).not.toHaveBeenCalled();
    expect(mockedEnsureUserCanReadChannelHistory).not.toHaveBeenCalled();
  });

  test("does not allow attendees when override disabled", async () => {
    jest
      .mocked(readServerAccessPolicy)
      .mockResolvedValueOnce({ ...channelPolicy, attendees: false });
    const result = await checkRecordedAttendee();

    expect(result).toMatchObject({ allowed: true, via: "channel_permissions" });
    expect(mockedEnsureUserCanConnectChannel).toHaveBeenCalledTimes(1);
    expect(mockedEnsureUserCanReadChannelHistory).toHaveBeenCalledTimes(1);
  });

  test("fails when voice channel id cannot be resolved", async () => {
    const meeting = buildMeeting({
      channelId: undefined,
      channelId_timestamp: undefined,
    });
    const result = await checkUserMeetingAccess({
      purpose: "browse",
      guildId: "guild-1",
      meeting,
      userId: "user-1",
    });

    expect(result).toEqual({ allowed: false, missing: ["voice_connect"] });
  });

  test("returns null when connect check is rate limited", async () => {
    mockedEnsureUserCanConnectChannel.mockResolvedValueOnce(null);
    const result = await checkUserMeetingAccess({
      purpose: "browse",
      guildId: "guild-1",
      meeting: buildMeeting(),
      userId: "user-1",
    });

    expect(result).toEqual({ allowed: null, missing: ["voice_connect"] });
  });

  test("rejects when user cannot connect", async () => {
    mockedEnsureUserCanConnectChannel.mockResolvedValueOnce(false);
    const result = await checkUserMeetingAccess({
      purpose: "browse",
      guildId: "guild-1",
      meeting: buildMeeting(),
      userId: "user-1",
    });

    expect(result).toEqual({ allowed: false, missing: ["voice_connect"] });
  });

  test("requires a notes reference even on legacy records", async () => {
    const meeting = buildMeeting({
      textChannelId: undefined,
      notesChannelId: undefined,
    });
    const result = await checkUserMeetingAccess({
      purpose: "browse",
      guildId: "guild-1",
      meeting,
      userId: "user-1",
    });

    expect(result).toEqual({ allowed: false, missing: ["notes_read_history"] });
    expect(mockedEnsureUserCanReadChannelHistory).not.toHaveBeenCalled();
  });

  test("returns null when notes history check is rate limited", async () => {
    mockedEnsureUserCanReadChannelHistory.mockResolvedValueOnce(null);
    const result = await checkUserMeetingAccess({
      purpose: "browse",
      guildId: "guild-1",
      meeting: buildMeeting(),
      userId: "user-1",
    });

    expect(result).toEqual({
      allowed: null,
      missing: ["notes_read_history"],
    });
  });

  test("rejects when user cannot read notes history", async () => {
    mockedEnsureUserCanReadChannelHistory.mockResolvedValueOnce(false);
    const result = await checkUserMeetingAccess({
      purpose: "browse",
      guildId: "guild-1",
      meeting: buildMeeting(),
      userId: "user-1",
    });

    expect(result).toEqual({
      allowed: false,
      missing: ["notes_read_history"],
    });
  });

  test("ensureUserCanAccessMeeting returns decision.allowed", async () => {
    const allowed = await ensureUserCanAccessMeeting({
      purpose: "browse",
      guildId: "guild-1",
      meeting: buildMeeting(),
      userId: "user-1",
    });

    expect(allowed).toBe(true);
  });
});

describe("guild history authority", () => {
  const authority = jest.mocked(readGuildPrincipal);
  const evaluate = (
    overrides: Partial<Parameters<typeof checkUserMeetingAccess>[0]> = {},
  ) =>
    checkUserMeetingAccess({
      purpose: "browse",
      guildId: "guild-1",
      userId: "user-1",
      meeting: buildMeeting(),
      ...overrides,
    });
  beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(readServerAccessPolicy).mockResolvedValue(channelPolicy);
    authority.mockResolvedValue(currentMember());
    jest.mocked(ensureUserCanConnectChannel).mockResolvedValue(false);
    jest.mocked(ensureUserCanReadChannelHistory).mockResolvedValue(false);
  });
  test.each(["guild_owner", "guild_administrator"] as const)(
    "allows %s independently of channels or attendance settings",
    async (via) => {
      authority.mockResolvedValue(currentMember(via));
      jest
        .mocked(readServerAccessPolicy)
        .mockResolvedValueOnce({ ...channelPolicy, attendees: false });
      await expect(evaluate()).resolves.toMatchObject({ allowed: true, via });
      await expect(
        evaluate({
          meeting: buildMeeting({
            channelId: undefined,
            channelId_timestamp: undefined,
          }),
        }),
      ).resolves.toMatchObject({ allowed: true, via });
      expect(ensureUserCanConnectChannel).not.toHaveBeenCalled();
      expect(ensureUserCanReadChannelHistory).not.toHaveBeenCalled();
    },
  );
  test("never grants for a different meeting guild", async () => {
    authority.mockResolvedValue(currentMember("guild_owner"));
    await expect(
      evaluate({ meeting: buildMeeting({ guildId: "other" }) }),
    ).resolves.toMatchObject({ allowed: false });
    expect(authority).not.toHaveBeenCalled();
  });
  test("restricted clients still verify membership while personal recordings skip it", async () => {
    authority.mockResolvedValue(currentMember("guild_owner"));
    await expect(evaluate({ purpose: "restricted" })).resolves.toMatchObject({
      allowed: false,
    });
    await expect(
      evaluate({
        meeting: buildMeeting({
          ownershipScope: "personal",
          ownerUserId: "other",
          guildId: "personal:other",
        }),
      }),
    ).resolves.toMatchObject({ allowed: false });
    expect(authority).toHaveBeenCalledTimes(1);
  });
  test("reuses proof only within a request and isolates actors and guilds", async () => {
    const accessContext = new Map();
    authority.mockResolvedValue(currentMember("guild_administrator"));
    await Promise.all([
      evaluate({ accessContext }),
      evaluate({ accessContext }),
    ]);
    expect(authority).toHaveBeenCalledTimes(1);
    await evaluate({ accessContext, userId: "user-2" });
    await evaluate({
      accessContext,
      guildId: "guild-2",
      meeting: buildMeeting({ guildId: "guild-2" }),
    });
    expect(authority).toHaveBeenCalledTimes(3);
    authority.mockResolvedValue(currentMember());
    await expect(evaluate({ accessContext: new Map() })).resolves.toMatchObject(
      { allowed: false },
    );
    expect(authority).toHaveBeenCalledTimes(4);
  });
  test("membership rate limits cannot be bypassed with channel proof", async () => {
    authority.mockResolvedValue(null);
    await expect(evaluate()).resolves.toMatchObject({ allowed: null });
    await expect(
      evaluate({
        meeting: buildMeeting({
          channelId: undefined,
          channelId_timestamp: undefined,
        }),
      }),
    ).resolves.toMatchObject({ allowed: null });
    jest.mocked(ensureUserCanConnectChannel).mockResolvedValue(true);
    await expect(evaluate()).resolves.toMatchObject({ allowed: null });
    jest.mocked(ensureUserCanReadChannelHistory).mockResolvedValue(true);
    await expect(evaluate()).resolves.toMatchObject({ allowed: null });
  });
});
