import { currentMember, channelPolicy } from "../../testSupport/meetingReader";
import { readServerAccessPolicy } from "../serverAccessPolicy";
jest.mock("../serverAccessPolicy", () => ({
  ...jest.requireActual<object>("../serverAccessPolicy"),
  readServerAccessPolicy: jest.fn(),
}));
jest.mock("../discordService", () => ({
  listGuildChannels: async () => [],
}));
beforeEach(() => {
  jest.mocked(readServerAccessPolicy).mockResolvedValue(channelPolicy);
});
import { readGuildPrincipal } from "../guildHistoryAuthorityService";
import { jest } from "@jest/globals";
import {
  checkUserMeetingAccess,
  resolvePersonalMeetingSharedGuildIds,
  type MeetingAccessDecision,
} from "../meetingAccessService";
import {
  ensureUserCanConnectChannel,
  ensureUserCanReadChannelHistory,
} from "../discordPermissionsService";
import { ensureUserInGuild } from "../guildAccessService";
import type { MeetingHistory } from "../../types/db";

jest.mock("../discordPermissionsService", () => ({
  ensureUserCanConnectChannel: jest.fn(),
  ensureUserCanReadChannelHistory: jest.fn(),
}));

jest.mock("../guildAccessService", () => ({
  ensureUserInGuild: jest.fn(),
}));

jest.mock("../guildHistoryAuthorityService", () => ({
  readGuildPrincipal: jest.fn(),
}));

const createMeeting = (
  overrides: Partial<MeetingHistory> = {},
): MeetingHistory => ({
  guildId: "guild-1",
  channelId: "voice-1",
  channelId_timestamp: "voice-1#2026-01-01T00:00:00.000Z",
  meetingId: "meeting-1",
  timestamp: "2026-01-01T00:00:00.000Z",
  participants: [],
  duration: 120,
  transcribeMeeting: true,
  generateNotes: true,
  ...overrides,
});

const expectAllowedVia = async (
  decision: Promise<MeetingAccessDecision>,
  via: Extract<MeetingAccessDecision, { allowed: true }>["via"],
) => {
  await expect(decision).resolves.toMatchObject({ allowed: true, via });
};

describe("meetingAccessService", () => {
  it("honors recorded legacy attendee mentions only when attendee override is enabled", async () => {
    const meeting = createMeeting({ attendees: ["<@123>"] });
    jest.mocked(ensureUserCanConnectChannel).mockResolvedValue(false);
    await expect(
      checkUserMeetingAccess({
        purpose: "browse",
        guildId: meeting.guildId,
        meeting,
        userId: "123",
      }),
    ).resolves.toMatchObject({ allowed: true, via: "attendee" });
    jest
      .mocked(readServerAccessPolicy)
      .mockResolvedValueOnce({ ...channelPolicy, attendees: false });
    await expect(
      checkUserMeetingAccess({
        purpose: "browse",
        guildId: meeting.guildId,
        meeting,
        userId: "123",
      }),
    ).resolves.toMatchObject({ allowed: false });
  });
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(readGuildPrincipal).mockResolvedValue(currentMember());
  });

  it("uses a guild meeting allowlist before inherited access checks", async () => {
    const meeting = createMeeting({
      attendees: ["<@123>"],
      restrictedUserIds: ["456"],
    });
    const options = {
      purpose: "browse" as const,
      guildId: meeting.guildId,
      meeting,
      userId: "456",
    };
    await expectAllowedVia(
      checkUserMeetingAccess(options),
      "meeting_allowlist",
    );
    await expect(
      checkUserMeetingAccess({ ...options, userId: "123" }),
    ).resolves.toEqual({ allowed: false, missing: [] });
    expect(readGuildPrincipal).toHaveBeenCalledTimes(2);
    expect(ensureUserCanConnectChannel).not.toHaveBeenCalled();
  });

  it("keeps an empty allowlist restricted and disables grants for service credentials", async () => {
    const meeting = createMeeting({ restrictedUserIds: [] });
    const options = {
      purpose: "browse" as const,
      guildId: meeting.guildId,
      meeting,
      userId: "123",
    };
    jest
      .mocked(readGuildPrincipal)
      .mockResolvedValue(currentMember("guild_owner"));
    await expectAllowedVia(checkUserMeetingAccess(options), "guild_owner");
    await expect(
      checkUserMeetingAccess({
        ...options,
        meeting: { ...meeting, restrictedUserIds: [options.userId] },
        purpose: "restricted",
      }),
    ).resolves.toEqual({ allowed: false, missing: [] });
    await expectAllowedVia(
      checkUserMeetingAccess({
        ...options,
        meeting: { ...meeting, restrictedUserIds: undefined },
      }),
      "guild_owner",
    );
  });

  it("allows personal meeting owners without Discord channel checks", async () => {
    await expectAllowedVia(
      checkUserMeetingAccess({
        purpose: "browse",
        guildId: "personal:user-1",
        meeting: createMeeting({
          guildId: "personal:user-1",
          ownershipScope: "personal",
          ownerUserId: "user-1",
        }),
        userId: "user-1",
      }),
      "owner",
    );

    expect(ensureUserCanConnectChannel).not.toHaveBeenCalled();
    expect(ensureUserCanReadChannelHistory).not.toHaveBeenCalled();
  });

  it("allows explicit user shares on personal meetings", async () => {
    await expectAllowedVia(
      checkUserMeetingAccess({
        purpose: "browse",
        guildId: "personal:user-1",
        meeting: createMeeting({
          guildId: "personal:user-1",
          ownershipScope: "personal",
          ownerUserId: "user-1",
          accessGrants: [{ targetType: "user", userId: "user-2" }],
        }),
        userId: "user-2",
      }),
      "user_share",
    );
  });

  it("allows guild shares on personal meetings when caller membership is provided", async () => {
    await expectAllowedVia(
      checkUserMeetingAccess({
        purpose: "browse",
        guildId: "personal:user-1",
        meeting: createMeeting({
          guildId: "personal:user-1",
          ownershipScope: "personal",
          ownerUserId: "user-1",
          accessGrants: [{ targetType: "guild", guildId: "guild-2" }],
        }),
        userId: "user-2",
        sharedGuildIds: ["guild-2"],
      }),
      "guild_share",
    );
  });

  it("resolves personal meeting guild shares from Discord membership", async () => {
    jest
      .mocked(ensureUserInGuild)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    await expect(
      resolvePersonalMeetingSharedGuildIds({
        accessToken: "token-1",
        meeting: createMeeting({
          guildId: "personal:user-1",
          ownershipScope: "personal",
          ownerUserId: "user-1",
          accessGrants: [
            { targetType: "guild", guildId: "guild-2" },
            { targetType: "guild", guildId: "guild-3" },
          ],
        }),
        userId: "user-2",
      }),
    ).resolves.toEqual(["guild-2"]);
  });

  it("returns null when personal meeting guild membership checks are rate limited", async () => {
    jest.mocked(ensureUserInGuild).mockResolvedValue(null);

    await expect(
      resolvePersonalMeetingSharedGuildIds({
        meeting: createMeeting({
          guildId: "personal:user-1",
          ownershipScope: "personal",
          ownerUserId: "user-1",
          accessGrants: [{ targetType: "guild", guildId: "guild-2" }],
        }),
        userId: "user-2",
      }),
    ).resolves.toBeNull();
  });

  it("denies personal meetings with no owner or share match", async () => {
    await expect(
      checkUserMeetingAccess({
        purpose: "browse",
        guildId: "personal:user-1",
        meeting: createMeeting({
          guildId: "personal:user-1",
          ownershipScope: "personal",
          ownerUserId: "user-1",
        }),
        userId: "user-2",
      }),
    ).resolves.toEqual({ allowed: false, missing: [] });

    expect(ensureUserCanConnectChannel).not.toHaveBeenCalled();
  });

  it("keeps guild meetings on Discord channel permission checks", async () => {
    jest.mocked(ensureUserCanConnectChannel).mockResolvedValue(true);
    jest.mocked(ensureUserCanReadChannelHistory).mockResolvedValue(true);

    await expectAllowedVia(
      checkUserMeetingAccess({
        purpose: "browse",
        guildId: "guild-1",
        meeting: createMeeting({ textChannelId: "text-1" }),
        userId: "user-2",
      }),
      "channel_permissions",
    );

    expect(ensureUserCanConnectChannel).toHaveBeenCalledWith({
      snapshot: expect.any(Object),
      guildId: "guild-1",
      channelId: "voice-1",
      userId: "user-2",
    });
    expect(ensureUserCanReadChannelHistory).toHaveBeenCalledWith({
      snapshot: expect.any(Object),
      guildId: "guild-1",
      channelId: "text-1",
      userId: "user-2",
    });
  });
});
