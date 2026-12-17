/** @jest-environment node */
import { resetMcpMeetingMocks } from "../../testSupport/mcpMeetingServiceMocks";
import { createMeeting } from "../../testSupport/mcpMeetingFixture";
import { jest } from "@jest/globals";
import { cache } from "../cacheService";
import {
  getGuildMemberCached,
  listBotGuildsCached,
  listGuildChannelsCached,
} from "../discordCacheService";
import { checkUserMeetingAccess } from "../meetingAccessService";
import {
  getMeetingHistoryService,
  listMeetingsForGuildInRangeService,
} from "../meetingHistoryService";
import { listMeetingUserIndexForUserInRangeService } from "../meetingUserIndexService";
import {
  listMcpMyMeetings,
  listMcpServersForUser,
  type ListMcpMyMeetingsInput,
} from "../mcpMeetingService";
import { MEETING_STATUS } from "../../types/meetingLifecycle";

// Exercise real membership caching within each test, isolated from any configured Redis.
jest.mock("../configService", () => {
  const actual =
    jest.requireActual<typeof import("../configService")>("../configService");
  return {
    ...actual,
    config: {
      ...actual.config,
      cache: { ...actual.config.cache, enabled: true, redisUrl: "" },
    },
  };
});

function listJanuaryMeetings(
  options: Partial<
    Pick<ListMcpMyMeetingsInput, "userId" | "mode" | "limit" | "archivedOnly">
  > = {},
) {
  return listMcpMyMeetings({
    userId: "user-1",
    mode: "attended",
    startDate: "2026-01-01T00:00:00.000Z",
    endDate: "2026-01-05T00:00:00.000Z",
    ...options,
  });
}

function createAttendedFallback() {
  return createMeeting("fallback", {
    guildId: "guild-1",
    timestamp: "2026-01-02T00:00:00.000Z",
    channelId_timestamp: "channel-1#2026-01-02T00:00:00.000Z",
    participants: [{ id: "user-1", username: "user1" }],
  });
}

function createIndexedJanuaryRow() {
  return {
    userId: "user-1",
    userTimestamp:
      "2026-01-03T00:00:00.000Z#guild-1#channel-1#2026-01-03T00:00:00.000Z",
    guildId: "guild-1",
    channelId_timestamp: "channel-1#2026-01-03T00:00:00.000Z",
    meetingId: "indexed",
    timestamp: "2026-01-03T00:00:00.000Z",
  };
}

function stubAttendedFallback(
  fallbackMeeting: ReturnType<typeof createMeeting>,
) {
  jest
    .mocked(listMeetingsForGuildInRangeService)
    .mockResolvedValue([fallbackMeeting]);
  jest.mocked(checkUserMeetingAccess).mockResolvedValue({
    allowed: true,
    via: "attendee",
  });
}

function stubPagedGuild(guildId: string, name: string) {
  const newestMeeting = createMeeting("newest", {
    guildId,
    timestamp: "2026-01-03T00:00:00.000Z",
    channelId_timestamp: "channel-1#2026-01-03T00:00:00.000Z",
  });
  const middleMeeting = createMeeting("middle", {
    guildId,
    timestamp: "2026-01-02T00:00:00.000Z",
    channelId_timestamp: "channel-1#2026-01-02T00:00:00.000Z",
  });
  const oldestMeeting = createMeeting("oldest", {
    guildId,
    timestamp: "2026-01-01T00:00:00.000Z",
    channelId_timestamp: "channel-1#2026-01-01T00:00:00.000Z",
  });
  jest
    .mocked(listBotGuildsCached)
    .mockResolvedValue([{ id: guildId, name, icon: null }]);
  jest
    .mocked(listMeetingsForGuildInRangeService)
    .mockResolvedValue([newestMeeting, middleMeeting, oldestMeeting]);
  jest.mocked(checkUserMeetingAccess).mockResolvedValue({
    allowed: true,
    via: "channel_permissions",
  });
}

describe("mcpMeetingService", () => {
  beforeEach(async () => {
    resetMcpMeetingMocks();
    await cache.clear("mcpServersForUser");
  });

  it("lists attended meetings across servers in chronological order", async () => {
    const indexedMeeting = createMeeting("indexed", {
      guildId: "guild-2",
      timestamp: "2026-01-03T00:00:00.000Z",
      channelId_timestamp: "channel-1#2026-01-03T00:00:00.000Z",
      participants: [{ id: "user-1", username: "user1" }],
    });
    const fallbackMeeting = createAttendedFallback();
    const inaccessibleByMode = createMeeting("not-attended", {
      guildId: "guild-1",
      timestamp: "2026-01-04T00:00:00.000Z",
      channelId_timestamp: "channel-1#2026-01-04T00:00:00.000Z",
      participants: [{ id: "other-user", username: "other" }],
    });
    jest.mocked(listBotGuildsCached).mockResolvedValue([
      { id: "guild-1", name: "Guild 1", icon: null },
      { id: "guild-2", name: "Guild 2", icon: null },
    ]);
    jest.mocked(listMeetingUserIndexForUserInRangeService).mockResolvedValue([
      {
        userId: "user-1",
        userTimestamp:
          "2026-01-03T00:00:00.000Z#guild-2#channel-1#2026-01-03T00:00:00.000Z",
        guildId: "guild-2",
        channelId_timestamp: "channel-1#2026-01-03T00:00:00.000Z",
        meetingId: "indexed",
        timestamp: "2026-01-03T00:00:00.000Z",
      },
    ]);
    jest.mocked(getMeetingHistoryService).mockResolvedValue(indexedMeeting);
    jest
      .mocked(listMeetingsForGuildInRangeService)
      .mockImplementation((guildId) =>
        Promise.resolve(
          guildId === "guild-1" ? [inaccessibleByMode, fallbackMeeting] : [],
        ),
      );
    jest.mocked(checkUserMeetingAccess).mockResolvedValue({
      allowed: true,
      via: "attendee",
    });

    await expect(listJanuaryMeetings({ limit: 2 })).resolves.toMatchObject({
      meetings: [
        { meetingId: "indexed", serverName: "Guild 2" },
        { meetingId: "fallback", serverName: "Guild 1" },
      ],
    });
  });

  it("lists indexed personal meetings without resolving Discord channels", async () => {
    const personalMeeting = createMeeting("personal-meeting", {
      guildId: "personal:user-1",
      channelId: "personal",
      channelId_timestamp: "personal#2026-01-03T00:00:00.000Z",
      ownershipScope: "personal",
      ownerUserId: "user-1",
      timestamp: "2026-01-03T00:00:00.000Z",
    });
    jest.mocked(listMeetingUserIndexForUserInRangeService).mockResolvedValue([
      {
        userId: "user-1",
        userTimestamp:
          "2026-01-03T00:00:00.000Z#personal:user-1#personal#2026-01-03T00:00:00.000Z",
        guildId: "personal:user-1",
        channelId_timestamp: "personal#2026-01-03T00:00:00.000Z",
        meetingId: "personal-meeting",
        timestamp: "2026-01-03T00:00:00.000Z",
        accessReason: "owner",
      },
    ]);
    jest.mocked(getMeetingHistoryService).mockResolvedValue(personalMeeting);
    jest.mocked(checkUserMeetingAccess).mockResolvedValue({
      allowed: true,
      via: "owner",
    });

    await expect(listJanuaryMeetings({ limit: 1 })).resolves.toMatchObject({
      meetings: [
        {
          meetingId: "personal-meeting",
          ownershipScope: "personal",
          serverName: "Personal",
          channelName: "Personal meeting",
        },
      ],
    });

    expect(listGuildChannelsCached).not.toHaveBeenCalled();
  });

  it("excludes cancelled meetings returned by the user index", async () => {
    const cancelledMeeting = createMeeting("cancelled", {
      guildId: "guild-1",
      timestamp: "2026-01-04T00:00:00.000Z",
      channelId_timestamp: "channel-1#2026-01-04T00:00:00.000Z",
      participants: [{ id: "user-1", username: "user1" }],
      status: MEETING_STATUS.CANCELLED,
    });
    const activeMeeting = createMeeting("active", {
      guildId: "guild-1",
      timestamp: "2026-01-03T00:00:00.000Z",
      channelId_timestamp: "channel-1#2026-01-03T00:00:00.000Z",
      participants: [{ id: "user-1", username: "user1" }],
    });
    jest
      .mocked(listBotGuildsCached)
      .mockResolvedValue([{ id: "guild-1", name: "Guild 1", icon: null }]);
    jest.mocked(listMeetingUserIndexForUserInRangeService).mockResolvedValue([
      {
        userId: "user-1",
        userTimestamp:
          "2026-01-04T00:00:00.000Z#guild-1#channel-1#2026-01-04T00:00:00.000Z",
        guildId: "guild-1",
        channelId_timestamp: "channel-1#2026-01-04T00:00:00.000Z",
        meetingId: "cancelled",
        timestamp: "2026-01-04T00:00:00.000Z",
      },
      {
        userId: "user-1",
        userTimestamp:
          "2026-01-03T00:00:00.000Z#guild-1#channel-1#2026-01-03T00:00:00.000Z",
        guildId: "guild-1",
        channelId_timestamp: "channel-1#2026-01-03T00:00:00.000Z",
        meetingId: "active",
        timestamp: "2026-01-03T00:00:00.000Z",
      },
    ]);
    jest
      .mocked(getMeetingHistoryService)
      .mockImplementation((_guildId, channelIdTimestamp) =>
        Promise.resolve(
          channelIdTimestamp === cancelledMeeting.channelId_timestamp
            ? cancelledMeeting
            : activeMeeting,
        ),
      );
    jest.mocked(listMeetingsForGuildInRangeService).mockResolvedValue([]);
    jest.mocked(checkUserMeetingAccess).mockResolvedValue({
      allowed: true,
      via: "attendee",
    });

    await expect(listJanuaryMeetings()).resolves.toMatchObject({
      meetings: [{ meetingId: "active", serverName: "Guild 1" }],
    });
    expect(checkUserMeetingAccess).toHaveBeenCalledTimes(1);
  });

  it("merges guild source frontiers even when indexed attended results fill a page", async () => {
    const indexedMeeting = createMeeting("indexed", {
      guildId: "guild-1",
      timestamp: "2026-01-03T00:00:00.000Z",
      channelId_timestamp: "channel-1#2026-01-03T00:00:00.000Z",
      participants: [{ id: "user-1", username: "user1" }],
    });
    const olderIndexedMeeting = createMeeting("older-indexed", {
      guildId: "guild-1",
      timestamp: "2026-01-02T00:00:00.000Z",
      channelId_timestamp: "channel-1#2026-01-02T00:00:00.000Z",
      participants: [{ id: "user-1", username: "user1" }],
    });
    jest
      .mocked(listBotGuildsCached)
      .mockResolvedValue([{ id: "guild-1", name: "Guild 1", icon: null }]);
    jest.mocked(listMeetingUserIndexForUserInRangeService).mockResolvedValue([
      createIndexedJanuaryRow(),
      {
        userId: "user-1",
        userTimestamp:
          "2026-01-02T00:00:00.000Z#guild-1#channel-1#2026-01-02T00:00:00.000Z",
        guildId: "guild-1",
        channelId_timestamp: "channel-1#2026-01-02T00:00:00.000Z",
        meetingId: "older-indexed",
        timestamp: "2026-01-02T00:00:00.000Z",
      },
    ]);
    jest
      .mocked(getMeetingHistoryService)
      .mockImplementation((_guildId, channelIdTimestamp) =>
        Promise.resolve(
          channelIdTimestamp === indexedMeeting.channelId_timestamp
            ? indexedMeeting
            : olderIndexedMeeting,
        ),
      );
    jest.mocked(checkUserMeetingAccess).mockResolvedValue({
      allowed: true,
      via: "attendee",
    });

    await expect(listJanuaryMeetings({ limit: 1 })).resolves.toMatchObject({
      meetings: [{ meetingId: "indexed", serverName: "Guild 1" }],
      hasMore: true,
      nextCursor: expect.any(String),
    });
    expect(listMeetingsForGuildInRangeService).toHaveBeenCalled();
  });

  it("returns an all-time My Meetings page with a cursor when more visible meetings exist", async () => {
    stubPagedGuild("guild-page", "Guild Page");

    const firstPage = await listMcpMyMeetings({
      userId: "user-page",
      mode: "accessible",
      range: "all",
      limit: 2,
    });

    expect(firstPage).toMatchObject({
      range: { startDate: "1970-01-01T00:00:00.000Z" },
      meetings: [
        { meetingId: "newest", serverName: "Guild Page" },
        { meetingId: "middle", serverName: "Guild Page" },
      ],
      hasMore: true,
      nextCursor: expect.any(String),
    });
    expect(listMeetingsForGuildInRangeService).toHaveBeenCalledWith(
      "guild-page",
      "1970-01-01T00:00:00.000Z",
      expect.any(String),
      100,
    );
  });

  it("uses a My Meetings cursor to fetch only older visible meetings", async () => {
    stubPagedGuild("guild-cursor", "Guild Cursor");

    const firstPage = await listMcpMyMeetings({
      userId: "user-cursor",
      mode: "accessible",
      range: "all",
      limit: 2,
    });
    const secondPage = await listMcpMyMeetings({
      userId: "user-cursor",
      limit: 2,
      cursor: firstPage.nextCursor ?? undefined,
    });

    expect(secondPage).toMatchObject({
      meetings: [{ meetingId: "oldest", serverName: "Guild Cursor" }],
      hasMore: false,
      nextCursor: null,
      discoveryComplete: true,
    });
  });

  it("uses permission access mode without requiring participant membership", async () => {
    const accessibleMeeting = createMeeting("accessible", {
      guildId: "guild-1",
      timestamp: "2026-01-02T00:00:00.000Z",
      channelId_timestamp: "channel-1#2026-01-02T00:00:00.000Z",
      participants: [{ id: "other-user", username: "other" }],
    });
    jest
      .mocked(listBotGuildsCached)
      .mockResolvedValue([{ id: "guild-1", name: "Guild 1", icon: null }]);
    jest
      .mocked(listMeetingsForGuildInRangeService)
      .mockResolvedValue([accessibleMeeting]);
    jest.mocked(checkUserMeetingAccess).mockResolvedValue({
      allowed: true,
      via: "channel_permissions",
    });

    await expect(
      listJanuaryMeetings({ mode: "accessible" }),
    ).resolves.toMatchObject({
      meetings: [{ meetingId: "accessible", serverName: "Guild 1" }],
    });
    expect(listMeetingUserIndexForUserInRangeService).toHaveBeenCalled();
  });

  it("filters archived-only My Meetings results before access checks", async () => {
    const activeMeeting = createMeeting("active", {
      guildId: "guild-1",
      timestamp: "2026-01-03T00:00:00.000Z",
      channelId_timestamp: "channel-1#2026-01-03T00:00:00.000Z",
    });
    const archivedMeeting = createMeeting("archived", {
      guildId: "guild-1",
      timestamp: "2026-01-02T00:00:00.000Z",
      channelId_timestamp: "channel-1#2026-01-02T00:00:00.000Z",
      archivedAt: "2026-01-04T00:00:00.000Z",
    });
    jest
      .mocked(listBotGuildsCached)
      .mockResolvedValue([{ id: "guild-1", name: "Guild 1", icon: null }]);
    jest
      .mocked(listMeetingsForGuildInRangeService)
      .mockResolvedValue([activeMeeting, archivedMeeting]);
    jest.mocked(checkUserMeetingAccess).mockResolvedValue({
      allowed: true,
      via: "channel_permissions",
    });

    await expect(
      listJanuaryMeetings({ mode: "accessible", archivedOnly: true }),
    ).resolves.toMatchObject({
      meetings: [{ meetingId: "archived", serverName: "Guild 1" }],
    });
    expect(checkUserMeetingAccess).toHaveBeenCalledTimes(1);
  });

  it("matches attended fallback meetings from legacy attendee mentions", async () => {
    const legacyMeeting = createMeeting("legacy", {
      guildId: "guild-1",
      timestamp: "2026-01-02T00:00:00.000Z",
      channelId_timestamp: "channel-1#2026-01-02T00:00:00.000Z",
      participants: [],
      attendees: ["<@123>"],
    });
    jest
      .mocked(listBotGuildsCached)
      .mockResolvedValue([{ id: "guild-1", name: "Guild 1", icon: null }]);
    jest
      .mocked(listMeetingUserIndexForUserInRangeService)
      .mockResolvedValue([]);
    jest
      .mocked(listMeetingsForGuildInRangeService)
      .mockResolvedValue([legacyMeeting]);
    jest.mocked(checkUserMeetingAccess).mockResolvedValue({
      allowed: true,
      via: "attendee",
    });

    await expect(listJanuaryMeetings({ userId: "123" })).resolves.toMatchObject(
      {
        meetings: [{ meetingId: "legacy", serverName: "Guild 1" }],
      },
    );
  });

  it("rejects custom My Meetings ranges without a start date", async () => {
    await expect(
      listMcpMyMeetings({ userId: "user-1", range: "custom" }),
    ).rejects.toMatchObject({
      code: "bad_request",
      message: "startDate is required when range is custom.",
    });

    expect(listBotGuildsCached).not.toHaveBeenCalled();
  });

  it("rejects preset My Meetings ranges with explicit date bounds", async () => {
    await expect(
      listMcpMyMeetings({
        userId: "user-1",
        range: "past_7_days",
        startDate: "2026-01-01T00:00:00.000Z",
        endDate: "2026-01-02T00:00:00.000Z",
      }),
    ).rejects.toMatchObject({
      code: "bad_request",
      message: "startDate and endDate are only allowed when range is custom.",
    });

    expect(listBotGuildsCached).not.toHaveBeenCalled();
  });

  it("normalizes custom My Meetings date bounds before querying", async () => {
    jest
      .mocked(listBotGuildsCached)
      .mockResolvedValue([{ id: "guild-1", name: "Guild 1", icon: null }]);
    jest
      .mocked(listMeetingUserIndexForUserInRangeService)
      .mockResolvedValue([]);
    jest.mocked(listMeetingsForGuildInRangeService).mockResolvedValue([]);

    await expect(
      listMcpMyMeetings({
        userId: "offset-user",
        mode: "attended",
        range: "custom",
        startDate: "2026-01-01T00:00:00-05:00",
        endDate: "2026-01-02T00:00:00+02:00",
      }),
    ).resolves.toEqual({
      range: {
        startDate: "2026-01-01T05:00:00.000Z",
        endDate: "2026-01-01T22:00:00.000Z",
      },
      mode: "attended",
      meetings: [],
      hasMore: false,
      nextCursor: null,
      discoveryComplete: true,
    });
    expect(listMeetingUserIndexForUserInRangeService).toHaveBeenCalledWith(
      "offset-user",
      "2026-01-01T05:00:00.000Z",
      "2026-01-01T22:00:00.000Z",
      100,
    );
    expect(listMeetingsForGuildInRangeService).toHaveBeenCalledWith(
      "guild-1",
      "2026-01-01T05:00:00.000Z",
      "2026-01-01T22:00:00.000Z",
      100,
    );
  });

  it.each([
    { field: "mode", invalid: "private" },
    { field: "serverIds", invalid: ["guild-1", 7] },
    { field: "tags", invalid: "tag" },
    { field: "archivedOnly", invalid: 1 },
    { field: "includeArchived", invalid: "true" },
  ])(
    "rejects invalid legacy cursor $field before server discovery",
    async ({ field, invalid }) => {
      const cursor = Buffer.from(
        JSON.stringify({
          timestamp: "2026-01-03T00:00:00.000Z",
          identity: "guild-1#channel-1#2026-01-03T00:00:00.000Z",
          [field]: invalid,
        }),
      ).toString("base64url");
      await expect(
        listMcpMyMeetings({ userId: "user-1", range: "all", cursor }),
      ).rejects.toMatchObject({
        code: "bad_request",
        message: "Invalid My Meetings cursor.",
      });
      expect(listBotGuildsCached).not.toHaveBeenCalled();
    },
  );

  it("caches accessible server lists for repeated polling", async () => {
    jest.mocked(listBotGuildsCached).mockResolvedValue([
      { id: "guild-1", name: "Guild 1", icon: null },
      { id: "guild-2", name: "Guild 2", icon: null },
    ]);

    const expectedServers = [
      { id: "guild-1", name: "Guild 1", icon: null },
      { id: "guild-2", name: "Guild 2", icon: null },
    ];
    await expect(listMcpServersForUser("polling-user")).resolves.toEqual(
      expectedServers,
    );
    await expect(listMcpServersForUser("polling-user")).resolves.toEqual(
      expectedServers,
    );

    expect(listBotGuildsCached).toHaveBeenCalledTimes(1);
    expect(getGuildMemberCached).toHaveBeenCalledTimes(2);
  });

  it("fails discovery explicitly: skips stale indexed meetings when attended mode history fetch fails", async () => {
    const fallbackMeeting = createAttendedFallback();
    jest
      .mocked(listBotGuildsCached)
      .mockResolvedValue([{ id: "guild-1", name: "Guild 1", icon: null }]);
    jest
      .mocked(listMeetingUserIndexForUserInRangeService)
      .mockResolvedValue([createIndexedJanuaryRow()]);
    jest.mocked(getMeetingHistoryService).mockRejectedValue(new Error("boom"));
    stubAttendedFallback(fallbackMeeting);

    await expect(listJanuaryMeetings()).rejects.toThrow("boom");
  });

  it("fails discovery explicitly: falls back to server ranges when attended mode index lookup fails", async () => {
    const fallbackMeeting = createAttendedFallback();
    jest
      .mocked(listBotGuildsCached)
      .mockResolvedValue([{ id: "guild-1", name: "Guild 1", icon: null }]);
    jest
      .mocked(listMeetingUserIndexForUserInRangeService)
      .mockRejectedValue(new Error("index unavailable"));
    stubAttendedFallback(fallbackMeeting);

    await expect(listJanuaryMeetings()).rejects.toThrow("index unavailable");

    expect(getMeetingHistoryService).not.toHaveBeenCalled();
  });

  it("fails discovery explicitly: skips servers whose My Meetings range fallback fails", async () => {
    const visibleMeeting = createMeeting("visible", {
      guildId: "guild-1",
      timestamp: "2026-01-02T00:00:00.000Z",
      channelId_timestamp: "channel-1#2026-01-02T00:00:00.000Z",
      participants: [{ id: "user-range", username: "userRange" }],
    });
    jest.mocked(listBotGuildsCached).mockResolvedValue([
      { id: "guild-1", name: "Guild 1", icon: null },
      { id: "guild-2", name: "Guild 2", icon: null },
    ]);
    jest
      .mocked(listMeetingUserIndexForUserInRangeService)
      .mockResolvedValue([]);
    jest
      .mocked(listMeetingsForGuildInRangeService)
      .mockImplementation((guildId) => {
        if (guildId === "guild-2") return Promise.reject(new Error("boom"));
        return Promise.resolve([visibleMeeting]);
      });
    jest.mocked(checkUserMeetingAccess).mockResolvedValue({
      allowed: true,
      via: "attendee",
    });

    await expect(listJanuaryMeetings({ userId: "user-range" })).rejects.toThrow(
      "boom",
    );
  });
});
