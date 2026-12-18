import "../deployment/coldNetworkGuard.cjs";
import { jest } from "@jest/globals";
import { getMeetingHistoryService } from "../../src/services/meetingHistoryService";
import { createMeeting } from "../../src/testSupport/mcpMeetingFixture";
import type { MeetingHistory } from "../../src/types/db";

jest.mock("../../src/services/meetingUpdateService", () => ({
  updateMeeting: jest.fn(),
}));

jest.mock("../../src/services/discordMessageService", () => ({
  updateDiscordMessage: jest.fn(),
  createDiscordMessage: jest.fn(),
  deleteDiscordMessage: jest.fn(),
  fetchDiscordMessage: jest.fn(),
  updateDiscordMessageEmbeds: jest.fn(),
}));

jest.mock("../../src/services/meetingDeletionService", () => ({
  ...jest.requireActual<
    typeof import("../../src/services/meetingDeletionService")
  >("../../src/services/meetingDeletionService"),
  deleteMeetingPermanently: jest.fn(),
}));

jest.mock("../../src/services/guildAccessService", () => ({
  ensureManageGuildWithUserToken: jest.fn(),
  ensureUserInGuild: jest.fn(),
  ensureBotInGuild: jest.fn(),
}));

jest.mock("../../src/services/meetingHistoryService", () => ({
  getMeetingHistoryService: jest.fn(),
  listRecentMeetingsForGuildService: jest.fn(),
  updateMeetingArchiveService: jest.fn(),
}));

jest.mock("../../src/services/storageService", () => ({
  fetchJsonFromS3: jest.fn(),
  getSignedObjectUrl: jest.fn(),
}));

jest.mock("../../src/services/meetingTimelineService", () => ({
  ...jest.requireActual<
    typeof import("../../src/services/meetingTimelineService")
  >("../../src/services/meetingTimelineService"),
  buildMeetingTimelineEventsFromHistory: jest.fn(() => []),
}));

jest.mock("../../src/services/summaryFeedbackService", () => ({
  getMeetingSummaryFeedback: jest.fn(),
}));

jest.mock("../../src/services/meetingSummaryService", () => ({
  generateMeetingSummaries: jest.fn(),
}));

jest.mock("../../src/services/openaiClient", () => ({
  createOpenAIClient: jest.fn(),
}));

jest.mock("../../src/services/langfusePromptService", () => ({
  getLangfuseChatPrompt: jest.fn(),
}));

jest.mock("../../src/services/modelFactory", () => ({
  buildModelOverrides: jest.fn((value) => value),
  getModelChoice: jest.fn(),
}));

jest.mock("../../src/services/openaiModelParams", () => ({
  resolveChatParamsForRole: jest.fn(),
  resolveModelParamsForContext: jest.fn(),
}));

jest.mock("../../src/services/modelChoiceService", () => ({
  resolveModelChoicesForContext: jest.fn(),
}));

jest.mock("../../src/services/discordPermissionsService", () => ({
  ensureUserCanViewChannel: jest.fn(),
  ensureUserCanManageChannel: jest.fn(),
}));

jest.mock("../../src/services/meetingAccessService", () => ({
  ensureUserCanAccessMeeting: jest.fn(),
  checkUserMeetingAccess: jest.fn(),
  resolvePersonalMeetingSharedGuildIds: jest.fn(async () => undefined),
}));

jest.mock("../../src/services/meetingArtifactAccessService", () => ({
  resolveMeetingArtifactAccess: jest.fn(),
  resolveServerMeetingArtifactAccess: jest.fn(),
}));

jest.mock("../../src/services/discordCacheService", () => ({
  listBotGuildsCached: jest.fn(),
  listGuildChannelsCached: jest.fn(),
  listGuildRolesCached: async () => [],
}));

export const routerMeetingId = "channel-1#2025-01-01T00:00:00.000Z";

export function createRouterMeeting(overrides: Partial<MeetingHistory> = {}) {
  return createMeeting("meeting-1", {
    guildId: "guild-1",
    channelId: "channel-1",
    channelId_timestamp: routerMeetingId,
    timestamp: "2025-01-01T00:00:00.000Z",
    duration: 1800,
    ...overrides,
  });
}

export function stubRouterNotes(overrides: Partial<MeetingHistory> = {}) {
  const history = createRouterMeeting({
    notes: "Old notes",
    transcriptS3Key: "transcripts/meeting-1.json",
    notesVersion: 1,
    ...overrides,
  });
  jest.mocked(getMeetingHistoryService).mockResolvedValue(history);
  return history;
}
