import type { NotionExportStatus } from "../../../src/types/notionIntegration";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../src/trpc/router";
import type { MeetingUpdatePublicDelivery } from "../../../src/services/meetingUpdateStatus";
import type { RenewalRecoveryView } from "../../../src/types/renewalRecovery";
import type {
  AskConversation,
  AskHistoryEntry,
  AskMessage,
  AskSharedConversation,
} from "../../../src/types/ask";
import type { DictionaryItem } from "../../../src/utils/dictionary";
import type {
  AutoRecordSettings,
  ChannelContext,
  FeedbackRecord,
  MeetingAccessGrant,
} from "../../../src/types/db";
import type { MeetingStatus } from "../../../src/types/meetingLifecycle";
import type { PaidPlan, BasicIntroOffer } from "../../../src/types/pricing";

export type AuthUser = {
  id: string;
  username?: string;
  avatar?: string | null;
  isSuperAdmin?: boolean;
};

type ChannelSummary = {
  id: string;
  name: string;
  botAccess: boolean;
  missingPermissions?: string[];
};

export type BillingData = {
  renewalRecovery?: RenewalRecoveryView;
  introOffer?: BasicIntroOffer;
  annualIntroOffer?: BasicIntroOffer;
  billingEnabled: boolean;
  tier: "free" | "basic" | "pro";
  status: string;
  stripeStatus?: string | null;
  billingSource?: "free" | "stripe" | "manual_comp" | "forced";
  stripeTier?: "free" | "basic" | "pro" | null;
  grantTier?: "basic" | "pro" | null;
  activeGrant?: {
    grantId: string;
    guildId: string;
    tier: "basic" | "pro";
    status: "active" | "revoked" | "expired";
    source: "manual_comp";
    startsAt: string;
    expiresAt?: string;
    publicNote?: string;
  } | null;
  nextBillingDate?: string | null;
  subscriptionId?: string | null;
  customerId?: string | null;
  hasStripeBilling?: boolean;
  canManageBillingPortal?: boolean;
  upgradeUrl?: string | null;
  portalUrl?: string | null;
  usage?: { usedMinutes?: number; limitMinutes?: number } | null;
};

export type MeetingSummaryRow = {
  id: string;
  meetingId: string;
  channelId: string;
  channelName: string;
  timestamp: string;
  duration: number;
  tags: string[];
  notes: string;
  summarySentence?: string;
  summaryLabel?: string;
  notesChannelId?: string;
  notesMessageId?: string;
  audioAvailable: boolean;
  transcriptAvailable: boolean;
  status?: MeetingStatus;
};

export type MeetingEvent = {
  id: string;
  type: "voice" | "chat" | "tts" | "presence" | "bot";
  time: string;
  speaker?: string;
  text: string;
  messageId?: string;
};

export type MeetingDetail = {
  updateDelivery?: MeetingUpdatePublicDelivery;
  id: string;
  meetingId: string;
  channelId: string;
  timestamp: string;
  duration: number;
  tags?: string[];
  notes?: string | null;
  summarySentence?: string | null;
  summaryLabel?: string | null;
  audioUrl?: string | null;
  attendees?: string[];
  events?: MeetingEvent[];
  status?: MeetingStatus;
};

export type MeetingResults = inferRouterOutputs<AppRouter>["meetings"];
export const savedNotesResult: MeetingResults["updateNotes"] = {
  ok: true,
  kind: "saved",
  delivery: {
    status: "unpublished",
    reason: null,
    pollable: false,
    desiredRevision: 1,
    syncedRevision: null,
    lastSuccess: null,
  },
};
export const savedRenameResult: MeetingResults["rename"] = {
  meetingName: "Renamed meeting",
  kind: "saved",
  delivery: savedNotesResult.delivery,
};
export const savedCorrectionResult: MeetingResults["applyNotesCorrection"] = {
  ...savedNotesResult,
  dictionaryTeachingInstruction: "Synthetic correction",
};
export type PricingPlansData = {
  plans: PaidPlan[];
  introOffer?: BasicIntroOffer;
  annualIntroOffer?: BasicIntroOffer;
};
export type BillingDataQuery = BillingData;
export type MeetingsDetailData = { meeting: MeetingDetail | null };
export type ChannelsData = {
  voiceChannels: ChannelSummary[];
  textChannels: ChannelSummary[];
};
export type AskListData = { conversations: AskHistoryEntry[] };
export type AskConversationData = {
  conversation: AskConversation | null;
  messages: AskMessage[];
};
export type AskSharedListData = { conversations: AskSharedConversation[] };
export type AskSharedConversationData = {
  conversation: AskConversation | null;
  messages: AskMessage[];
  shared: AskSharedConversation | null;
};
export type AskPublicConversationData = AskSharedConversationData;
export type MeetingShareStateData = {
  meetingSharingPolicy: "off" | "server" | "public";
  state: {
    visibility: "private" | "server" | "public";
    shareId: string | null;
    rotated: boolean;
    sharedAt?: string;
    sharedByUserId?: string;
    sharedByTag?: string;
  };
};
export const serverShareState: MeetingShareStateData = {
  meetingSharingPolicy: "server",
  state: {
    visibility: "server",
    shareId: "share-1",
    rotated: false,
  },
};
export const rotatedShareState: MeetingShareStateData = {
  meetingSharingPolicy: "server",
  state: {
    visibility: "server",
    shareId: "share-2",
    rotated: true,
  },
};
export type PersonalShareStateData = {
  accessGrants: MeetingAccessGrant[];
};
export type NotionStatusData = {
  configured: boolean;
  connected: boolean;
  workspaceName?: string;
  workspaceId?: string;
};
export type NotionExportStatusData = NotionExportStatus;
export type NotionAutomationStatusData = {
  configured: boolean;
  userConnected: boolean;
  workspaceName?: string;
  workspaceId?: string;
  automation?: {
    enabled: boolean;
    ownerUserId?: string;
    ownerConnected: boolean;
    workspaceName?: string;
    workspaceId?: string;
    destinationType?: "page";
    destinationPageId: string;
    destinationTitle?: string;
    destinationUrl?: string;
    channelIds: string[];
    tags: string[];
    lastError?: string;
    updatedAt?: string;
  };
};
export type NotionDestinationPagesData = {
  pages: { id: string; title: string; url?: string }[];
};
export type NotionMutationResult = {
  ok: boolean;
  pageUrl?: string;
  exportedNotesVersion?: number;
};
export type RulesData = { rules: AutoRecordSettings[] };
export type ContextData = {
  context?: string | null;
  defaultTags?: string[] | null;
  defaultNotesChannelId?: string | null;
  liveVoiceEnabled?: boolean | null;
  liveVoiceTtsVoice?: string | null;
  chatTtsEnabled?: boolean | null;
  chatTtsVoice?: string | null;
  askMembersEnabled?: boolean | null;
  askSharingPolicy?: "off" | "server" | "public" | null;
};
export type ChannelContextsData = { contexts: ChannelContext[] };
export type DictionaryListData = { entries: DictionaryItem[] };
type ConfigSnapshot = {
  values: Record<string, { value?: unknown; gated?: boolean; source?: string }>;
  tier?: "free" | "basic" | "pro";
  missingRequired: string[];
};
export type ConfigServerData = {
  registry: {
    key: string;
    label: string;
    description: string;
    category: string;
    valueType: string;
    defaultValue: unknown;
    ui: {
      type: string;
      options?: string[];
      min?: number;
      max?: number;
      step?: number;
    };
  }[];
  snapshot: ConfigSnapshot;
  overrides: { scopeId: string; configKey: string; value: unknown }[];
};
export type ConfigGlobalData = {
  registry: ConfigServerData["registry"];
  values: { key: string; value?: unknown; source: string }[];
  appconfigValues: Record<string, unknown>;
  overrides: { scopeId: string; configKey: string; value: unknown }[];
  appconfigEnabled: boolean;
  validation?: { missingRequired: string[] };
};
export type AdminFeedbackData = {
  items: FeedbackRecord[];
  nextCursor?: string | null;
  guildsById?: Record<string, string>;
};

export const defaultAskConversation: AskConversation = {
  id: "conv-1",
  title: "Conversation",
  summary: "",
  createdAt: "2024-01-01T00:00:00Z",
  updatedAt: "2024-01-01T00:00:00Z",
};
