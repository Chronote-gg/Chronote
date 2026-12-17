import { readGuildPrincipal } from "../services/guildHistoryAuthorityService";
import { currentMember } from "./meetingReader";
jest.mock("../services/guildHistoryAuthorityService", () => ({
  readGuildPrincipal: jest.fn(),
}));
import { jest } from "@jest/globals";
import {
  createLegacyBrowseFixture,
  browseCursorFixture as mockCursor,
} from "./meetingBrowseLegacy";
import {
  getGuildMemberCached,
  listBotGuildsCached,
  listGuildChannelsCached,
} from "../services/discordCacheService";
import {
  getMeetingHistoryService,
  listMeetingsForGuildInRangeService,
} from "../services/meetingHistoryService";
import { listMeetingUserIndexForUserInRangeService } from "../services/meetingUserIndexService";
import { getSnapshotBoolean } from "../services/unifiedConfigService";

jest.mock("../services/discordService", () => ({
  isDiscordApiError: jest.fn(
    (error: unknown) => error instanceof Error && "status" in error,
  ),
}));

jest.mock("../services/discordCacheService", () => ({
  getGuildMemberCached: jest.fn(),
  listBotGuildsCached: jest.fn(),
  listGuildChannelsCached: jest.fn(),
  listGuildRolesCached: jest.fn(async () => []),
}));

jest.mock("../services/meetingAccessService", () => ({
  checkUserMeetingAccess: jest.fn(),
}));

jest.mock("../services/meetingHistoryService", () => ({
  getMeetingHistoryService: jest.fn(),
  listMeetingsForGuildInRangeService: jest.fn(),
  listRecentMeetingsForGuildService: jest.fn(),
}));

jest.mock("../services/meetingUserIndexService", () => ({
  listMeetingUserIndexForUserInRangeService: jest.fn(),
}));

jest.mock("../services/storageService", () => ({
  fetchJsonFromS3: jest.fn(),
}));

jest.mock("../services/unifiedConfigService", () => ({
  getSnapshotBoolean: jest.fn(() => true),
  resolveConfigSnapshot: jest.fn(() => Promise.resolve({})),
}));

const mockBrowse = createLegacyBrowseFixture({
  history: listMeetingsForGuildInRangeService,
  index: listMeetingUserIndexForUserInRangeService,
  get: getMeetingHistoryService,
});
jest.mock("../repositories/meetingHistoryRepository", () => ({
  getMeetingHistoryRepository: () => mockBrowse.history,
}));
jest.mock("../repositories/meetingUserIndexRepository", () => ({
  getMeetingUserIndexRepository: () => mockBrowse.index,
}));
jest.mock(
  "../db",
  () =>
    jest.requireActual<typeof import("./meetingBrowseLegacy")>(
      "./meetingBrowseLegacy",
    ).browseCursorFixture.storage,
);

export function resetMcpMeetingMocks() {
  mockBrowse.reset();
  mockCursor.reset();
  jest.clearAllMocks();
  jest.mocked(readGuildPrincipal).mockResolvedValue(currentMember());
  jest.mocked(listMeetingsForGuildInRangeService).mockResolvedValue([]);
  jest.mocked(listMeetingUserIndexForUserInRangeService).mockResolvedValue([]);
  jest.mocked(getSnapshotBoolean).mockReturnValue(true);
  jest.mocked(getGuildMemberCached).mockResolvedValue({ roles: [] });
  jest.mocked(listBotGuildsCached).mockResolvedValue([]);
  jest
    .mocked(listGuildChannelsCached)
    .mockResolvedValue([{ id: "channel-1", name: "Meeting Room", type: 2 }]);
}
