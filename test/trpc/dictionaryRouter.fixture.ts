import type { Request, Response } from "express";
import type { MeetingHistory } from "../../src/types/db";
import type {
  DictionaryTeachingContextRecord,
  DictionaryTeachingDraftRecord,
} from "../../src/types/dictionaryTeaching";
import { getMockUser, resetMockStore } from "../../src/repositories/mockStore";
import { ensureManageGuildWithUserToken } from "../../src/services/guildAccessService";
import { generateDictionaryTeachingDrafts } from "../../src/services/dictionaryTeachingService";
import * as dictionaryService from "../../src/services/dictionaryService";
import { captureEvent } from "../../src/services/analyticsService";
import {
  resolveServerAttendeeAccessEnabled,
  resolveServerMeetingArtifactAccess,
} from "../../src/services/meetingArtifactAccessService";
import { getMeetingHistoryService } from "../../src/services/meetingHistoryService";
import { checkUserMeetingAccess } from "../../src/services/meetingAccessService";
import { createMeetingMentionReplacer } from "../../src/services/meetingMentionService";

export { dictionaryService, captureEvent };
export const drafts = new Map<string, DictionaryTeachingDraftRecord>();
export const contexts = new Map<string, DictionaryTeachingContextRecord>();
export const tokenStore = {
  getDraft: jest.fn(async (token: string) => drafts.get(token) ?? null),
  setDraft: jest.fn(
    async (token: string, record: DictionaryTeachingDraftRecord) => {
      drafts.set(token, record);
    },
  ),
  deleteDraft: jest.fn(async (token: string) => {
    drafts.delete(token);
  }),
  getContext: jest.fn(async (token: string) => contexts.get(token) ?? null),
  setContext: jest.fn(
    async (token: string, record: DictionaryTeachingContextRecord) => {
      contexts.set(token, record);
    },
  ),
  deleteContext: jest.fn(async (token: string) => {
    contexts.delete(token);
  }),
};

jest.mock("../../src/services/guildAccessService", () => ({
  ensureManageGuildWithUserToken: jest.fn(),
  ensureUserInGuild: jest.fn(),
  ensureBotInGuild: jest.fn(),
}));

jest.mock("../../src/services/dictionaryTeachingService", () => ({
  ...jest.requireActual("../../src/services/dictionaryTeachingService"),
  generateDictionaryTeachingDrafts: jest.fn(),
}));

jest.mock("../../src/services/analyticsService", () => ({
  captureEvent: jest.fn(),
  shutdownAnalytics: jest.fn(),
}));

jest.mock("../../src/services/meetingArtifactAccessService", () => ({
  ...jest.requireActual("../../src/services/meetingArtifactAccessService"),
  resolveServerAttendeeAccessEnabled: jest.fn(),
  resolveServerMeetingArtifactAccess: jest.fn(),
}));

jest.mock("../../src/services/meetingHistoryService", () => ({
  ...jest.requireActual("../../src/services/meetingHistoryService"),
  getMeetingHistoryService: jest.fn(),
}));

jest.mock("../../src/services/meetingAccessService", () => ({
  ...jest.requireActual("../../src/services/meetingAccessService"),
  checkUserMeetingAccess: jest.fn(),
}));

jest.mock("../../src/services/meetingMentionService", () => ({
  createMeetingMentionReplacer: jest.fn(),
}));

jest.mock("../../src/services/dictionaryTeachingTokenStore", () => ({
  createDictionaryTeachingTokenStore: () => tokenStore,
}));

jest.mock("../../src/services/openaiModelParams", () => ({
  resolveModelParamsForContext: jest.fn(async () => ({
    dictionaryTeaching: { samplingMode: "temperature", temperature: 0 },
  })),
  resolveChatParamsForRole: jest.fn(),
}));

jest.mock("../../src/services/modelChoiceService", () => ({
  resolveModelChoicesForContext: jest.fn(async () => ({
    dictionaryTeaching: "gpt-5-mini",
  })),
}));

jest.mock("uuid", () => {
  let index = 0;
  return {
    v4: () => `00000000-0000-4000-8000-${String(++index).padStart(12, "0")}`,
  };
});

import { appRouter } from "../../src/trpc/router";

export const buildDictionaryCaller = (
  user = getMockUser(),
  headers: Request["headers"] = {},
) =>
  appRouter.createCaller({
    req: { session: {}, headers } as Request,
    res: { setHeader: jest.fn() } as unknown as Response,
    user,
  });

export function useDictionaryRouterMocks() {
  beforeEach(() => {
    jest.clearAllMocks();
    drafts.clear();
    contexts.clear();
    resetMockStore();
    jest.mocked(ensureManageGuildWithUserToken).mockResolvedValue(true);
    jest.mocked(resolveServerMeetingArtifactAccess).mockResolvedValue({
      transcriptAccessEnabled: true,
      audioAccessEnabled: true,
    });
    jest.mocked(resolveServerAttendeeAccessEnabled).mockResolvedValue(true);
    jest.mocked(getMeetingHistoryService).mockResolvedValue({
      guildId: "guild-1",
      channelId_timestamp: "meeting-1",
      channelId: "channel-1",
    } as MeetingHistory);
    jest.mocked(checkUserMeetingAccess).mockResolvedValue({
      allowed: true,
      via: "channel_permissions",
    });
    jest.mocked(createMeetingMentionReplacer).mockResolvedValue({
      toText: (text) =>
        text.replaceAll("<@123>", "@Alice").replaceAll("<@&456>", "@Leads"),
      toMarkdown: (text) => text,
    });
    jest.mocked(generateDictionaryTeachingDrafts).mockResolvedValue({
      drafts: [
        {
          draftId: "10000000-0000-4000-8000-000000000001",
          preferredTerm: "Jon Smythe",
          observedForms: ["John Smith"],
          description: "Apollo contact",
          ambiguity: null,
          evidence: [
            { source: "instruction", quote: "the exact name is Jon Smythe" },
          ],
          action: "create",
        },
      ],
      model: {
        model: "gpt-5-mini",
        promptName: "chronote-dictionary-teaching-chat",
        promptVersion: 1,
      },
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });
}
