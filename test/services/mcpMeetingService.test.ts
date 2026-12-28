import { currentMember } from "../../src/testSupport/meetingReader";
import { readGuildPrincipal } from "../../src/services/guildHistoryAuthorityService";
import { fetchJsonFromS3 } from "../../src/services/storageService";
/** @jest-environment node */
import {
  getSnapshotBoolean,
  resolveConfigSnapshot,
} from "../../src/services/unifiedConfigService";
import {
  createLegacyBrowseFixture,
  browseCursorFixture as mockCursor,
} from "../../src/testSupport/meetingBrowseLegacy";
import { beforeEach, describe, expect, test, jest } from "@jest/globals";
import type { MeetingHistory } from "../../src/types/db";
import {
  getGuildMemberCached,
  listBotGuildsCached,
  listGuildChannelsCached,
} from "../../src/services/discordCacheService";
import {
  getMeetingHistoryService,
  listMeetingsForGuildInRangeService,
} from "../../src/services/meetingHistoryService";
import { listMeetingUserIndexForUserInRangeService } from "../../src/services/meetingUserIndexService";
import { checkUserMeetingAccess } from "../../src/services/meetingAccessService";
import {
  getMcpMeetingSummary,
  getMcpMeetingTranscript,
  listMcpMeetings,
  listMcpMyMeetings,
} from "../../src/services/mcpMeetingService";

jest.mock("../../src/services/configService", () => ({
  config: {
    mock: { fixedNowMs: undefined },
    server: { sessionSecret: "test-secret" },
    frontend: { siteUrl: "https://app.example.com" },
    cache: {
      enabled: false,
      keyPrefix: "test",
      redisUrl: "",
      referencesTtlSeconds: 60,
      memorySize: 100,
      invalidationEnabled: false,
      defaultTtlSeconds: 60,
      discord: { membersTtlSeconds: 60 },
    },
  },
}));

jest.mock("../../src/services/serverAccessPolicy", () => ({
  readServerAccessPolicy: async () => ({
    revision: 0,
    attendees: true,
    portal: { mode: "all" },
    channelAccess: { mode: "off" },
  }),
  audienceMatches: (audience: { mode: string }) => audience.mode === "all",
}));
jest.mock("../../src/services/discordService", () => ({
  isDiscordApiError: jest.fn(
    (error: unknown) => error instanceof Error && "status" in error,
  ),
}));

jest.mock("../../src/services/discordCacheService", () => ({
  getGuildMemberCached: jest.fn(),
  listBotGuildsCached: jest.fn(),
  listGuildChannelsCached: jest.fn(),
}));

jest.mock("../../src/services/meetingHistoryService", () => ({
  getMeetingHistoryService: jest.fn(),
  listMeetingsForGuildInRangeService: jest.fn(),
  listRecentMeetingsForGuildService: jest.fn(),
}));

jest.mock("../../src/services/meetingUserIndexService", () => ({
  listMeetingUserIndexForUserInRangeService: jest.fn(),
}));

jest.mock("../../src/services/meetingAccessService", () => ({
  checkUserMeetingAccess: jest.fn(),
}));

jest.mock("../../src/services/storageService", () => ({
  fetchJsonFromS3: jest.fn(),
}));

jest.mock("../../src/services/unifiedConfigService", () => ({
  resolveConfigSnapshot: jest.fn(async () => ({})),
  getSnapshotBoolean: jest.fn(() => true),
}));

const mockBrowse = createLegacyBrowseFixture({
  history: listMeetingsForGuildInRangeService,
  index: listMeetingUserIndexForUserInRangeService,
  get: getMeetingHistoryService,
});
jest.mock("../../src/repositories/meetingHistoryRepository", () => ({
  getMeetingHistoryRepository: () => mockBrowse.history,
}));
jest.mock("../../src/repositories/meetingUserIndexRepository", () => ({
  getMeetingUserIndexRepository: () => mockBrowse.index,
}));
jest.mock(
  "../../src/db",
  () =>
    jest.requireActual<
      typeof import("../../src/testSupport/meetingBrowseLegacy")
    >("../../src/testSupport/meetingBrowseLegacy").browseCursorFixture.storage,
);

jest.mock("../../src/services/guildHistoryAuthorityService", () => ({
  readGuildPrincipal: jest.fn(),
}));
jest.mock("../../src/services/discordPermissionsService", () => ({
  ensureUserCanConnectChannel: async () => false,
  ensureUserCanReadChannelHistory: async () => false,
}));

const meeting: MeetingHistory = {
  guildId: "guild-old",
  channelId_timestamp: "voice-1#2026-01-02T00:00:00.000Z",
  meetingId: "meeting-1",
  channelId: "voice-1",
  timestamp: "2026-01-02T00:00:00.000Z",
  participants: [{ id: "user-1", username: "Tester" }],
  duration: 1800,
  transcribeMeeting: true,
  generateNotes: true,
  notes: "Summary: private sync",
};

describe("mcpMeetingService", () => {
  const mockedGetGuildMember = jest.mocked(getGuildMemberCached);
  const mockedListBotGuilds = jest.mocked(listBotGuildsCached);
  const mockedListGuildChannels = jest.mocked(listGuildChannelsCached);
  const mockedGetMeetingHistory = jest.mocked(getMeetingHistoryService);
  const mockedListMeetingUserIndex = jest.mocked(
    listMeetingUserIndexForUserInRangeService,
  );
  const mockedCheckMeetingAccess = jest.mocked(checkUserMeetingAccess);

  beforeEach(() => {
    mockBrowse.reset();
    mockCursor.reset();
    jest.resetAllMocks();
    jest.mocked(getSnapshotBoolean).mockReturnValue(true);
    jest
      .mocked(resolveConfigSnapshot)
      .mockResolvedValue(
        {} as Awaited<ReturnType<typeof resolveConfigSnapshot>>,
      );
    jest.mocked(listMeetingsForGuildInRangeService).mockResolvedValue([]);
    jest
      .mocked(listMeetingUserIndexForUserInRangeService)
      .mockResolvedValue([]);
    mockedGetGuildMember.mockRejectedValue(
      Object.assign(new Error("not a member"), { status: 404 }),
    );
    mockedListBotGuilds.mockResolvedValue([]);
    mockedListGuildChannels.mockResolvedValue([]);
    mockedGetMeetingHistory.mockResolvedValue(meeting);
    mockedListMeetingUserIndex.mockResolvedValue([
      {
        userId: "user-1",
        userTimestamp: `2026-01-02T00:00:00.000Z#${meeting.guildId}#${meeting.channelId_timestamp}`,
        guildId: meeting.guildId,
        channelId_timestamp: meeting.channelId_timestamp,
        meetingId: meeting.meetingId,
        timestamp: meeting.timestamp,
      },
    ]);
    mockedCheckMeetingAccess.mockResolvedValue({
      allowed: true,
      via: "attendee",
    });
  });

  test("keeps the restricted caller in the assigned server across read paths", async () => {
    const request = {
      guildId: meeting.guildId,
      userId: "service",
      id: meeting.channelId_timestamp,
      restriction: { guildId: "other-server" },
    };
    await expect(getMcpMeetingSummary(request)).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(listMcpMeetings(request)).resolves.toEqual({ meetings: [] });
    expect(mockedGetMeetingHistory).not.toHaveBeenCalled();
  });

  test("denies both a stale index entry and a direct summary after departure", async () => {
    mockedCheckMeetingAccess.mockImplementation(
      jest.requireActual<
        typeof import("../../src/services/meetingAccessService")
      >("../../src/services/meetingAccessService").checkUserMeetingAccess,
    );
    jest.mocked(readGuildPrincipal).mockResolvedValue(false);
    const result = await listMcpMyMeetings({
      userId: "user-1",
      range: "custom",
      startDate: "2026-01-01T00:00:00.000Z",
      endDate: "2026-01-03T00:00:00.000Z",
    });
    expect(result.meetings).toHaveLength(0);
    await expect(
      getMcpMeetingSummary({
        userId: "user-1",
        guildId: meeting.guildId,
        id: meeting.channelId_timestamp,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(readGuildPrincipal).toHaveBeenCalledWith({
      guildId: meeting.guildId,
      userId: "user-1",
    });
  });
  test("authorized MCP notes retain warning metadata without recovery identities", async () => {
    mockedGetMeetingHistory.mockResolvedValue({
      ...meeting,
      status: "interrupted",
      capture: {
        kind: "interrupted",
        startedAt: meeting.timestamp,
        endedAt: null,
        detectedAt: "2026-01-02T01:00:00Z",
      },
      recovery: {
        disposition: "claimed",
        stage: "notes",
        executionVersion: 3,
        attempt: 1,
        retry: { maxAttempts: 4, nextAttemptAt: null },
      },
    });
    const result = await getMcpMeetingSummary({
      userId: "user-1",
      guildId: meeting.guildId,
      id: meeting.channelId_timestamp,
    });
    expect(result.meeting.captureNotice).toContain(
      "These notes cover only the saved recording.",
    );
    expect(result.meeting.notes).toBe(meeting.notes);
    expect(result.meeting.recovery).toEqual({
      disposition: "claimed",
      stage: "notes",
    });
    mockedCheckMeetingAccess.mockResolvedValue({
      allowed: false,
      reason: "not_attendee",
    });
    await expect(
      getMcpMeetingSummary({
        userId: "user-1",
        guildId: meeting.guildId,
        id: meeting.channelId_timestamp,
      }),
    ).rejects.toThrow();
  });
  describe("guild authority through real shared authorization", () => {
    const input = {
      userId: "admin-1",
      guildId: meeting.guildId,
      id: meeting.channelId_timestamp,
    };
    beforeEach(() => {
      mockedGetGuildMember.mockResolvedValue({
        user: { id: "admin-1" },
        roles: [],
      });
      mockedCheckMeetingAccess.mockImplementation(
        jest.requireActual<
          typeof import("../../src/services/meetingAccessService")
        >("../../src/services/meetingAccessService").checkUserMeetingAccess,
      );
      jest
        .mocked(readGuildPrincipal)
        .mockResolvedValue(currentMember("guild_administrator"));
      mockedGetMeetingHistory.mockResolvedValue({
        ...meeting,
        participants: [],
        transcript: "Synthetic transcript",
      });
    });
    test("opens a deleted-channel meeting and transcript for a non-attendee Administrator", async () => {
      expect((await getMcpMeetingSummary(input)).meeting.id).toBe(input.id);
      expect((await getMcpMeetingTranscript(input)).transcript).toBe(
        "Synthetic transcript",
      );
    });
    test("reuses fresh authority across rows within one list request", async () => {
      jest.mocked(listMeetingsForGuildInRangeService).mockResolvedValue([
        { ...meeting, participants: [] },
        { ...meeting, meetingId: "meeting-2", participants: [] },
      ]);
      const result = await listMcpMeetings({
        ...input,
        startDate: "2026-01-01T00:00:00Z",
      });
      expect(result.meetings).toHaveLength(2);
      expect(readGuildPrincipal).toHaveBeenCalledTimes(1);
    });
    test.each([getMcpMeetingSummary, getMcpMeetingTranscript])(
      "restricted detail and transcript retain deleted-channel and allowlist denials",
      async (read) => {
        await expect(
          read({
            ...input,
            restriction: { guildId: input.guildId, channelIds: ["other"] },
          }),
        ).rejects.toMatchObject({ code: "forbidden" });
        await expect(
          read({
            ...input,
            restriction: { guildId: input.guildId, channelIds: ["voice-1"] },
          }),
        ).rejects.toMatchObject({ code: "forbidden" });
        expect(readGuildPrincipal).toHaveBeenCalledTimes(1);
        expect(fetchJsonFromS3).not.toHaveBeenCalled();
      },
    );
    test("artifact settings remain enforced after guild authority allows reading", async () => {
      jest.mocked(getSnapshotBoolean).mockReturnValue(false);
      await expect(getMcpMeetingSummary(input)).resolves.toHaveProperty(
        "meeting.id",
        input.id,
      );
      await expect(getMcpMeetingTranscript(input)).rejects.toMatchObject({
        code: "artifact_unavailable",
      });
      expect(fetchJsonFromS3).not.toHaveBeenCalled();
    });
  });
});
