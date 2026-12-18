import { askQueryMocks, resetAskQueries } from "./askQueries";
export {
  askStartingContextQuery,
  askSettingsQuery,
  setAskSettingsQuery,
} from "./askQueries";
import { emptyMeetingBrowse } from "./emptyMeetingBrowse";
import type { QueryState, MutationState } from "./trpcState";
import {
  buildQueryState,
  buildMutationState,
  resetQueryState,
  resetMutationState,
} from "./trpcState";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../src/trpc/router";
import type { RenewalRecoveryView } from "../../../src/types/renewalRecovery";
import type { BillingChangeView } from "../../../src/types/billingChange";
import type { RenewalView, RenewalResult } from "../../../src/types/renewal";
import { jest } from "@jest/globals";
import type { AskConversation } from "../../../src/types/ask";
import type { DictionaryItem } from "../../../src/utils/dictionary";
import { buildTrpcUtils, resetTrpcUtils } from "./trpcQueryUtils";
import {
  type AuthUser,
  type MeetingResults,
  savedNotesResult,
  savedRenameResult,
  savedCorrectionResult,
  type PricingPlansData,
  type BillingDataQuery,
  type MeetingsDetailData,
  type ChannelsData,
  type AskListData,
  type AskConversationData,
  type AskSharedListData,
  type AskSharedConversationData,
  type AskPublicConversationData,
  type MeetingShareStateData,
  serverShareState,
  rotatedShareState,
  type PersonalShareStateData,
  type NotionStatusData,
  type NotionExportStatusData,
  type NotionAutomationStatusData,
  type NotionDestinationPagesData,
  type NotionMutationResult,
  type RulesData,
  type ContextData,
  type ChannelContextsData,
  type DictionaryListData,
  type ConfigServerData,
  type ConfigGlobalData,
  type AdminFeedbackData,
  defaultAskConversation,
} from "./trpcMockData";

export type {
  BillingData,
  MeetingDetail,
  MeetingEvent,
  MeetingSummaryRow,
} from "./trpcMockData";

export const authQuery = buildQueryState<AuthUser | null>(null);
export const guildQuery = buildQueryState<{
  guilds: { id: string; name: string; canManage?: boolean }[];
} | null>(null);
export const pricingQuery = buildQueryState<PricingPlansData>({ plans: [] });
export const billingChangeQuery = buildQueryState<BillingChangeView>({
  kind: "none",
  enabled: false,
});
export const billingChangePrepare = buildMutationState<
  [unknown],
  BillingChangeView
>({ kind: "none", enabled: false });
export const billingChangeConfirm = buildMutationState<
  [unknown],
  BillingChangeView
>({ kind: "none", enabled: false });
export const billingChangeCancel = buildMutationState<
  [unknown],
  BillingChangeView
>({ kind: "none", enabled: false });
export const billingRenewalQuery = buildQueryState<RenewalView>({
  state: { kind: "not_applicable" },
  canManageBilling: false,
  lifecycleAnalyticsEnabled: false,
});
export const billingRenewalMutation = buildMutationState<
  [unknown],
  RenewalResult
>({ kind: "changed" });
export const billingQuery = buildQueryState<BillingDataQuery | null>(null);
export const meetingsDetailQuery = buildQueryState<MeetingsDetailData>({
  meeting: null,
});
export const serversChannelsQuery = buildQueryState<ChannelsData>({
  voiceChannels: [],
  textChannels: [],
});
export const askListQuery = buildQueryState<AskListData>({ conversations: [] });
export const askSharedListQuery = buildQueryState<AskSharedListData>({
  conversations: [],
});
export const askConversationQuery = buildQueryState<AskConversationData>({
  conversation: null,
  messages: [],
});
export const askSharedConversationQuery =
  buildQueryState<AskSharedConversationData>({
    conversation: null,
    messages: [],
    shared: null,
  });
export const askPublicConversationQuery =
  buildQueryState<AskPublicConversationData>({
    conversation: null,
    messages: [],
    shared: null,
  });
export const meetingShareStateQuery = buildQueryState<MeetingShareStateData>({
  meetingSharingPolicy: "server",
  state: {
    visibility: "private",
    shareId: null,
    rotated: false,
  },
});
export const personalShareStateQuery = buildQueryState<PersonalShareStateData>({
  accessGrants: [],
});
export const notionStatusQuery = buildQueryState<NotionStatusData>({
  configured: true,
  connected: false,
});
export const notionExportStatusQuery = buildQueryState<NotionExportStatusData>({
  exported: false,
  currentNotesVersion: 1,
  outdated: false,
});
export const notionAutomationStatusQuery =
  buildQueryState<NotionAutomationStatusData>({
    configured: true,
    userConnected: false,
  });
export const notionDestinationPagesQuery =
  buildQueryState<NotionDestinationPagesData>({ pages: [] });
export const autorecordListQuery = buildQueryState<RulesData>({ rules: [] });
export const contextQuery = buildQueryState<ContextData | null>(null);
export const channelContextsQuery = buildQueryState<ChannelContextsData>({
  contexts: [],
});
export const dictionaryListQuery = buildQueryState<DictionaryListData>({
  entries: [],
});
export const configServerQuery = buildQueryState<ConfigServerData>({
  registry: [],
  snapshot: { values: {}, tier: "free", missingRequired: [] },
  overrides: [],
});
export const configGlobalQuery = buildQueryState<ConfigGlobalData>({
  registry: [],
  values: [],
  appconfigValues: {},
  overrides: [],
  appconfigEnabled: false,
});
export const adminFeedbackQuery = buildQueryState<AdminFeedbackData>({
  items: [],
  nextCursor: null,
  guildsById: {},
});

export const billingRenewalCancelMutation = buildMutationState<
  [unknown],
  RenewalRecoveryView
>({ status: "none" });
export const billingCheckoutMutation = buildMutationState<
  [unknown],
  { url: string }
>({ url: "https://example.com/checkout" });
export const billingPortalMutation = buildMutationState<
  [unknown],
  { url: string }
>({ url: "https://example.com/portal" });
export const askMutation = buildMutationState<
  [unknown],
  inferRouterOutputs<AppRouter>["ask"]["ask"] | undefined
>(undefined);
export const askRenameMutation = buildMutationState<[unknown], void>(undefined);
export const askVisibilityMutation = buildMutationState<
  [unknown],
  { conversation: AskConversation } | null
>(null);
export const askArchiveMutation = buildMutationState<
  [unknown],
  { conversation: AskConversation }
>({
  conversation: defaultAskConversation,
});
export const meetingsArchiveMutation = buildMutationState<[unknown], void>(
  undefined,
);
export const meetingsDeleteMutation = buildMutationState<[unknown], void>(
  undefined,
);
export const meetingsRenameMutation = buildMutationState<
  [unknown],
  MeetingResults["rename"]
>(savedRenameResult);
export const meetingsUpdateNotesMutation = buildMutationState<
  [unknown],
  MeetingResults["updateNotes"]
>(savedNotesResult);
export const meetingsImportNotesMutation = buildMutationState<
  [unknown],
  MeetingResults["importNotes"]
>(savedNotesResult);
export const meetingsRetryProcessingMutation = buildMutationState<
  [unknown],
  MeetingResults["retryProcessing"] | undefined
>(undefined);
export const meetingsSuggestNotesCorrectionMutation = buildMutationState<
  [unknown],
  { token: string; diff: string; changed: boolean }
>({
  token: "mock-notes-correction-token",
  diff: "+ mock diff",
  changed: true,
});
export const meetingsApplyNotesCorrectionMutation = buildMutationState<
  [unknown],
  MeetingResults["applyNotesCorrection"]
>(savedCorrectionResult);
export const meetingsShareSetVisibilityMutation = buildMutationState<
  [unknown],
  MeetingShareStateData
>(serverShareState);
export const meetingsShareRotateMutation = buildMutationState<
  [unknown],
  MeetingShareStateData
>(rotatedShareState);
export const meetingsSetPersonalShareGrantsMutation = buildMutationState<
  [unknown],
  PersonalShareStateData
>({ accessGrants: [] });
export const notionExportMeetingMutation = buildMutationState<
  [unknown],
  NotionMutationResult
>({ ok: true, pageUrl: "https://notion.so/page-1", exportedNotesVersion: 1 });
export const notionSyncMeetingMutation = buildMutationState<
  [unknown],
  NotionMutationResult
>({ ok: true, pageUrl: "https://notion.so/page-1", exportedNotesVersion: 1 });
export const notionRetryAutomationMutation = buildMutationState<
  [unknown],
  NotionMutationResult
>({ ok: true, pageUrl: "https://notion.so/page-1", exportedNotesVersion: 1 });
export const notionSaveAutomationMutation = buildMutationState<
  [unknown],
  { ok: true }
>({ ok: true });
export const notionDisableAutomationMutation = buildMutationState<
  [unknown],
  { ok: true }
>({ ok: true });
export const serviceAccountsListQuery = buildQueryState<{
  serviceAccounts: never[];
  canCreate: boolean;
}>({ serviceAccounts: [], canCreate: true });
export const serviceAccountCreateMutation = buildMutationState<
  [unknown],
  { token: string }
>({ token: "cnsa_mock_token" });
export const serviceAccountRevokeMutation = buildMutationState<
  [unknown],
  { revoked: true }
>({ revoked: true });
export const autorecordAddMutation = buildMutationState<[unknown], void>(
  undefined,
);
export const autorecordRemoveMutation = buildMutationState<[unknown], void>(
  undefined,
);
export const contextSetMutation = buildMutationState<[unknown], void>(
  undefined,
);
export const channelContextsSetMutation = buildMutationState<[unknown], void>(
  undefined,
);
export const channelContextsClearMutation = buildMutationState<[unknown], void>(
  undefined,
);
export const dictionaryUpsertMutation = buildMutationState<
  [unknown],
  { entry: DictionaryItem }
>({ entry: { term: "Example" } });
export const dictionaryRemoveMutation = buildMutationState<
  [unknown],
  { ok: true }
>({ ok: true });
export const dictionaryClearMutation = buildMutationState<
  [unknown],
  { ok: true }
>({ ok: true });
export const dictionaryPreviewTeachingMutation = buildMutationState<
  [unknown],
  {
    token: string;
    expiresAtMs: number;
    drafts: Array<{
      draftId: string;
      preferredTerm: string | null;
      observedForms: string[];
      description: string | null;
      ambiguity: string | null;
      evidence: Array<{
        source: "instruction" | "notes_diff" | "transcript_excerpt";
        quote: string;
      }>;
      action: "create" | "update" | "conflict" | "needs_input";
    }>;
  }
>({
  token: "11111111-1111-4111-8111-111111111111",
  expiresAtMs: Date.now() + 15 * 60 * 1_000,
  drafts: [],
});
export const dictionaryCommitTeachingMutation = buildMutationState<
  [unknown],
  { results: Array<{ draftId: string; ok: boolean }> }
>({ results: [] });
export const configSetServerMutation = buildMutationState<[unknown], void>(
  undefined,
);
export const configClearServerMutation = buildMutationState<[unknown], void>(
  undefined,
);
export const configPublishGlobalMutation = buildMutationState<[unknown], void>(
  undefined,
);
export const configClearGlobalMutation = buildMutationState<[unknown], void>(
  undefined,
);
export const feedbackSubmitSummaryMutation = buildMutationState<
  [unknown],
  void
>(undefined);
export const feedbackSubmitAskMutation = buildMutationState<[unknown], void>(
  undefined,
);
export const contactFeedbackSubmitMutation = buildMutationState<
  [unknown],
  { ok: boolean }
>({ ok: true });
type ContactFeedbackUploadUrlResult = {
  url: string;
  key: string;
  uploadToken: string;
  fields: Record<string, string>;
};

let contactFeedbackUploadCounter = 0;

const nextContactFeedbackUploadUrlResult =
  (): ContactFeedbackUploadUrlResult => {
    contactFeedbackUploadCounter += 1;
    return {
      url: `https://s3.example.com/presigned-${contactFeedbackUploadCounter}`,
      key: `contact-feedback/test-${contactFeedbackUploadCounter}.png`,
      uploadToken: `upload-token-${contactFeedbackUploadCounter}`,
      fields: {
        key: `contact-feedback/test-${contactFeedbackUploadCounter}.png`,
        "Content-Type": "image/png",
        policy: "test-policy",
        "x-amz-signature": "test-signature",
      },
    };
  };

export const contactFeedbackGetUploadUrlMutation: MutationState<
  [unknown],
  ContactFeedbackUploadUrlResult
> = {
  mutateAsync: jest.fn(async () => nextContactFeedbackUploadUrlResult()),
  isPending: false,
  reset: jest.fn(),
};

const resetContactFeedbackGetUploadUrlMutation = () => {
  contactFeedbackUploadCounter = 0;
  contactFeedbackGetUploadUrlMutation.isPending = false;
  contactFeedbackGetUploadUrlMutation.mutateAsync.mockReset();
  contactFeedbackGetUploadUrlMutation.mutateAsync.mockImplementation(async () =>
    nextContactFeedbackUploadUrlResult(),
  );
  contactFeedbackGetUploadUrlMutation.reset.mockReset();
};

export const trpcUtils = buildTrpcUtils();

export const resetTrpcMocks = () => {
  resetMutationState(billingRenewalCancelMutation, { status: "none" });
  resetQueryState(billingChangeQuery, { kind: "none", enabled: false });
  resetMutationState(billingChangePrepare, { kind: "none", enabled: false });
  resetMutationState(billingChangeConfirm, { kind: "none", enabled: false });
  resetMutationState(billingChangeCancel, { kind: "none", enabled: false });
  resetQueryState(authQuery, null);
  resetQueryState(guildQuery, null);
  resetQueryState(pricingQuery, { plans: [] });
  resetQueryState(billingQuery, null);
  resetQueryState(billingRenewalQuery, {
    state: { kind: "not_applicable" },
    canManageBilling: false,
    lifecycleAnalyticsEnabled: false,
  });
  resetMutationState(billingRenewalMutation, { kind: "changed" });
  resetQueryState(meetingsDetailQuery, { meeting: null });
  resetQueryState(serversChannelsQuery, {
    voiceChannels: [],
    textChannels: [],
  });
  resetQueryState(askListQuery, { conversations: [] });
  resetAskQueries();
  resetQueryState(askSharedListQuery, { conversations: [] });
  resetQueryState(askConversationQuery, { conversation: null, messages: [] });
  resetQueryState(askSharedConversationQuery, {
    conversation: null,
    messages: [],
    shared: null,
  });
  resetQueryState(askPublicConversationQuery, {
    conversation: null,
    messages: [],
    shared: null,
  });
  resetQueryState(meetingShareStateQuery, {
    meetingSharingPolicy: "server",
    state: {
      visibility: "private",
      shareId: null,
      rotated: false,
    },
  });
  resetQueryState(personalShareStateQuery, { accessGrants: [] });
  resetQueryState(notionStatusQuery, {
    configured: true,
    connected: false,
  });
  resetQueryState(notionExportStatusQuery, {
    exported: false,
    currentNotesVersion: 1,
    outdated: false,
  });
  resetQueryState(notionAutomationStatusQuery, {
    configured: true,
    userConnected: false,
  });
  resetQueryState(notionDestinationPagesQuery, { pages: [] });
  resetQueryState(autorecordListQuery, { rules: [] });
  resetQueryState(contextQuery, null);
  resetQueryState(channelContextsQuery, { contexts: [] });
  resetQueryState(dictionaryListQuery, { entries: [] });
  resetQueryState(configServerQuery, {
    registry: [],
    snapshot: { values: {}, tier: "free", missingRequired: [] },
    overrides: [],
  });
  resetQueryState(configGlobalQuery, {
    registry: [],
    values: [],
    appconfigValues: {},
    overrides: [],
    appconfigEnabled: false,
  });
  resetQueryState(adminFeedbackQuery, {
    items: [],
    nextCursor: null,
    guildsById: {},
  });

  resetMutationState(billingCheckoutMutation, {
    url: "https://example.com/checkout",
  });
  resetMutationState(billingPortalMutation, {
    url: "https://example.com/portal",
  });
  resetMutationState(askMutation, undefined);
  resetMutationState(askRenameMutation, undefined);
  resetMutationState(askVisibilityMutation, null);
  resetMutationState(askArchiveMutation, {
    conversation: defaultAskConversation,
  });
  resetMutationState(meetingsArchiveMutation, undefined);
  resetMutationState(meetingsDeleteMutation, undefined);
  resetMutationState(meetingsRenameMutation, savedRenameResult);
  resetMutationState(meetingsUpdateNotesMutation, savedNotesResult);
  resetMutationState(meetingsImportNotesMutation, savedNotesResult);
  resetMutationState(meetingsRetryProcessingMutation, undefined);
  resetMutationState(meetingsSuggestNotesCorrectionMutation, {
    token: "mock-notes-correction-token",
    diff: "+ mock diff",
    changed: true,
  });
  resetMutationState(
    meetingsApplyNotesCorrectionMutation,
    savedCorrectionResult,
  );
  resetMutationState(meetingsShareSetVisibilityMutation, serverShareState);
  resetMutationState(meetingsShareRotateMutation, rotatedShareState);
  resetMutationState(meetingsSetPersonalShareGrantsMutation, {
    accessGrants: [],
  });
  resetMutationState(notionExportMeetingMutation, {
    ok: true,
    pageUrl: "https://notion.so/page-1",
    exportedNotesVersion: 1,
  });
  resetMutationState(notionSyncMeetingMutation, {
    ok: true,
    pageUrl: "https://notion.so/page-1",
    exportedNotesVersion: 1,
  });
  resetMutationState(notionRetryAutomationMutation, {
    ok: true,
    pageUrl: "https://notion.so/page-1",
    exportedNotesVersion: 1,
  });
  resetMutationState(notionSaveAutomationMutation, { ok: true });
  resetMutationState(notionDisableAutomationMutation, { ok: true });
  resetMutationState(autorecordAddMutation, undefined);
  resetMutationState(autorecordRemoveMutation, undefined);
  resetMutationState(contextSetMutation, undefined);
  resetMutationState(channelContextsSetMutation, undefined);
  resetMutationState(channelContextsClearMutation, undefined);
  resetMutationState(dictionaryUpsertMutation, { entry: { term: "Example" } });
  resetMutationState(dictionaryRemoveMutation, { ok: true });
  resetMutationState(dictionaryClearMutation, { ok: true });
  resetMutationState(dictionaryPreviewTeachingMutation, {
    token: "11111111-1111-4111-8111-111111111111",
    expiresAtMs: Date.now() + 15 * 60 * 1_000,
    drafts: [],
  });
  resetMutationState(dictionaryCommitTeachingMutation, { results: [] });
  resetMutationState(configSetServerMutation, undefined);
  resetMutationState(configClearServerMutation, undefined);
  resetMutationState(configPublishGlobalMutation, undefined);
  resetMutationState(configClearGlobalMutation, undefined);
  resetMutationState(feedbackSubmitSummaryMutation, undefined);
  resetMutationState(feedbackSubmitAskMutation, undefined);
  resetMutationState(contactFeedbackSubmitMutation, { ok: true });
  resetContactFeedbackGetUploadUrlMutation();

  resetTrpcUtils(trpcUtils);
};

function querySetter<T>(state: QueryState<T>) {
  return (next: Partial<QueryState<T>>) => {
    Object.assign(state, next);
  };
}

export const setPricingQuery = querySetter(pricingQuery);
export const setBillingQuery = querySetter(billingQuery);
export const setMeetingsDetailQuery = querySetter(meetingsDetailQuery);
export const setServersChannelsQuery = querySetter(serversChannelsQuery);
export const setAskListQuery = querySetter(askListQuery);
export const setAskSharedListQuery = querySetter(askSharedListQuery);
export const setAskConversationQuery = querySetter(askConversationQuery);
export const setAskSharedConversationQuery = querySetter(
  askSharedConversationQuery,
);
export const setAskPublicConversationQuery = querySetter(
  askPublicConversationQuery,
);
export const setMeetingShareStateQuery = querySetter(meetingShareStateQuery);
export const setPersonalShareStateQuery = querySetter(personalShareStateQuery);
export const setNotionStatusQuery = querySetter(notionStatusQuery);
export const setNotionExportStatusQuery = querySetter(notionExportStatusQuery);
export const setNotionAutomationStatusQuery = querySetter(
  notionAutomationStatusQuery,
);
export const setNotionDestinationPagesQuery = querySetter(
  notionDestinationPagesQuery,
);
export const setAutorecordListQuery = querySetter(autorecordListQuery);
export const setContextQuery = querySetter(contextQuery);
export const setChannelContextsQuery = querySetter(channelContextsQuery);
export const setDictionaryListQuery = querySetter(dictionaryListQuery);
export const setConfigServerQuery = querySetter(configServerQuery);
export const setConfigGlobalQuery = querySetter(configGlobalQuery);
export const setAdminFeedbackQuery = querySetter(adminFeedbackQuery);
export const setAuthQuery = querySetter<{ id: string } | null>(authQuery);
export const setGuildQuery = querySetter(guildQuery);

jest.mock("../../../src/frontend/services/trpc", () => ({
  trpc: {
    useUtils: () => trpcUtils,
    auth: { me: { useQuery: () => authQuery } },
    servers: {
      listEligible: { useQuery: () => guildQuery },
      channels: { useQuery: () => serversChannelsQuery },
    },
    pricing: { plans: { useQuery: () => pricingQuery } },
    billing: {
      change: { useQuery: () => billingChangeQuery },
      prepareChange: { useMutation: () => billingChangePrepare },
      confirmChange: { useMutation: () => billingChangeConfirm },
      cancelChange: { useMutation: () => billingChangeCancel },
      cancelRenewalPayment: { useMutation: () => billingRenewalCancelMutation },
      renewal: { useQuery: () => billingRenewalQuery },
      reactivateRenewal: { useMutation: () => billingRenewalMutation },
      me: { useQuery: () => billingQuery },
      checkout: { useMutation: () => billingCheckoutMutation },
      portal: { useMutation: () => billingPortalMutation },
    },
    ask: {
      ...askQueryMocks,
      listConversations: { useQuery: () => askListQuery },
      listSharedConversations: { useQuery: () => askSharedListQuery },
      getConversation: { useQuery: () => askConversationQuery },
      getSharedConversation: { useQuery: () => askSharedConversationQuery },
      getPublicConversation: { useQuery: () => askPublicConversationQuery },
      ask: { useMutation: () => askMutation },
      rename: { useMutation: () => askRenameMutation },
      setVisibility: { useMutation: () => askVisibilityMutation },
      setArchived: { useMutation: () => askArchiveMutation },
    },
    serverAccess: {
      get: { useQuery: () => ({ isLoading: true }) },
      roles: { useQuery: () => ({}) },
      channels: { useQuery: () => ({}) },
      channel: { useQuery: () => ({ isLoading: true }) },
      saveChannel: { useMutation: () => ({}) },
      save: { useMutation: () => ({}) },
    },
    meetings: {
      openLink: {
        useQuery: () => ({
          data: { accessScope: "server" },
          isFetchedAfterMount: true,
        }),
      },
      myList: { useInfiniteQuery: emptyMeetingBrowse },
      detail: { useQuery: () => meetingsDetailQuery },
      setArchived: { useMutation: () => meetingsArchiveMutation },
      delete: { useMutation: () => meetingsDeleteMutation },
      rename: { useMutation: () => meetingsRenameMutation },
      updateNotes: { useMutation: () => meetingsUpdateNotesMutation },
      importNotes: { useMutation: () => meetingsImportNotesMutation },
      retryProcessing: { useMutation: () => meetingsRetryProcessingMutation },
      suggestNotesCorrection: {
        useMutation: () => meetingsSuggestNotesCorrectionMutation,
      },
      applyNotesCorrection: {
        useMutation: () => meetingsApplyNotesCorrectionMutation,
      },
      personalShareState: { useQuery: () => personalShareStateQuery },
      setPersonalShareGrants: {
        useMutation: () => meetingsSetPersonalShareGrantsMutation,
      },
    },
    meetingShares: {
      getShareState: { useQuery: () => meetingShareStateQuery },
      setVisibility: { useMutation: () => meetingsShareSetVisibilityMutation },
      rotate: { useMutation: () => meetingsShareRotateMutation },
    },
    notion: {
      status: { useQuery: () => notionStatusQuery },
      automationStatus: { useQuery: () => notionAutomationStatusQuery },
      destinationPages: { useQuery: () => notionDestinationPagesQuery },
      exportStatus: { useQuery: () => notionExportStatusQuery },
      exportMeeting: { useMutation: () => notionExportMeetingMutation },
      syncMeeting: { useMutation: () => notionSyncMeetingMutation },
      retryAutomationExport: {
        useMutation: () => notionRetryAutomationMutation,
      },
      saveAutomationConfig: { useMutation: () => notionSaveAutomationMutation },
      disableAutomation: { useMutation: () => notionDisableAutomationMutation },
    },
    serviceAccounts: {
      list: { useQuery: () => serviceAccountsListQuery },
      create: { useMutation: () => serviceAccountCreateMutation },
      revoke: { useMutation: () => serviceAccountRevokeMutation },
    },
    autorecord: {
      list: { useQuery: () => autorecordListQuery },
      add: { useMutation: () => autorecordAddMutation },
      remove: { useMutation: () => autorecordRemoveMutation },
    },
    context: {
      get: { useQuery: () => contextQuery },
      set: { useMutation: () => contextSetMutation },
    },
    channelContexts: {
      list: { useQuery: () => channelContextsQuery },
      set: { useMutation: () => channelContextsSetMutation },
      clear: { useMutation: () => channelContextsClearMutation },
    },
    dictionary: {
      list: { useQuery: () => dictionaryListQuery },
      upsert: { useMutation: () => dictionaryUpsertMutation },
      remove: { useMutation: () => dictionaryRemoveMutation },
      clear: { useMutation: () => dictionaryClearMutation },
      previewTeaching: {
        useMutation: () => dictionaryPreviewTeachingMutation,
      },
      commitTeaching: {
        useMutation: () => dictionaryCommitTeachingMutation,
      },
    },
    config: {
      server: { useQuery: () => configServerQuery },
      global: { useQuery: () => configGlobalQuery },
      setServerOverride: { useMutation: () => configSetServerMutation },
      clearServerOverride: { useMutation: () => configClearServerMutation },
      publishGlobal: { useMutation: () => configPublishGlobalMutation },
      clearGlobal: { useMutation: () => configClearGlobalMutation },
    },
    adminFeedback: {
      list: { useQuery: () => adminFeedbackQuery },
    },
    feedback: {
      submitSummary: { useMutation: () => feedbackSubmitSummaryMutation },
      submitAsk: { useMutation: () => feedbackSubmitAskMutation },
    },
    contactFeedback: {
      submit: { useMutation: () => contactFeedbackSubmitMutation },
      getUploadUrl: {
        useMutation: () => contactFeedbackGetUploadUrlMutation,
      },
    },
  },
}));
