import type { BillingChangeOperation } from "../types/billingChange";
import type { RenewalOperation, RenewalControl } from "../types/renewal";
import type { HistoryWriterBoundary } from "../types/historyWriterBoundary";
import type { HistoricalOfferImport } from "../types/historicalOfferImport";
import type { OfferUsage } from "../types/offerUsage";
import type { PurchaseAttempt, PurchaseIncident } from "../types/purchase";
import type { DeploymentControlRecord } from "../types/deploymentControl";
import type { AuthedProfile } from "../trpc/context";
import type {
  AutoRecordSettings,
  ActiveMeetingLease,
  EntitlementGrant,
  GuildSubscription,
  ChannelContext,
  ServerContext,
  MeetingHistory,
  GuildInstaller,
  PaymentTransaction,
  OnboardingState,
  StripeWebhookEvent,
  UserSpeechSettings,
  ChatTtsMonthlyUsage,
  ConfigOverrideRecord,
  DictionaryEntry,
  FeedbackRecord,
  ContactFeedbackRecord,
  MeetingShareByMeetingRecord,
  MeetingShareRecord,
  PersonalMediaUploadJobRecord,
  PersonalRecordingSegmentRecord,
} from "../types/db";
import type {
  AskConversation,
  AskMessage,
  AskSharedConversation,
} from "../types/ask";
import { buildMockConfigOverrides } from "./mockConfigOverrides";
import { config } from "../services/configService";
import type {
  DiscordChannel,
  DiscordGuild,
  DiscordGuildMember,
  DiscordRole,
} from "./types";
import {
  buildMockMeetingHistory,
  mockVoiceChannels,
} from "./mockMeetingHistory";
import { buildMockAskConversations } from "./mockAskConversations";

import type {
  RenewalRecovery,
  RenewalRecoveryPointer,
} from "../types/renewalRecovery";

type MockStore = {
  renewalRecoveryRecords: Map<string, RenewalRecovery>;
  renewalRecoveryPointers: Map<string, RenewalRecoveryPointer>;
  activeMeetingLeases: Map<string, ActiveMeetingLease>;
  deploymentControlRecords: Map<string, DeploymentControlRecord>;
  billingChangeOperations: Map<string, BillingChangeOperation>;
  billingChangeControls: Map<string, { operationId: string }>;
  renewalOperations: Map<string, RenewalOperation>;
  renewalControls: Map<string, RenewalControl>;
  purchaseAttempts: Map<string, PurchaseAttempt>;
  offerUsages: Map<string, OfferUsage>;
  historicalOfferImports: Map<string, HistoricalOfferImport>;
  historyWriterBoundaries: Map<string, HistoryWriterBoundary>;
  purchaseIncidents: Map<string, PurchaseIncident>;
  user: AuthedProfile;
  userGuilds: DiscordGuild[];
  botGuilds: DiscordGuild[];
  channelsByGuild: Map<string, DiscordChannel[]>;
  rolesByGuild: Map<string, DiscordRole[]>;
  membersByGuild: Map<string, DiscordGuildMember>;
  objectsByKey: Map<string, string | Buffer>;
  autoRecordByGuild: Map<string, AutoRecordSettings[]>;
  serverContexts: Map<string, ServerContext>;
  channelContexts: Map<string, ChannelContext>;
  guildInstallers: Map<string, GuildInstaller>;
  entitlementGrants: Map<string, EntitlementGrant>;
  subscriptions: Map<string, GuildSubscription>;
  paymentTransactions: Map<string, PaymentTransaction>;
  stripeWebhookEvents: Map<string, StripeWebhookEvent>;
  onboardingStates: Map<string, OnboardingState>;
  meetingHistoryByGuild: Map<string, MeetingHistory[]>;
  personalMediaUploadsById: Map<string, PersonalMediaUploadJobRecord>;
  personalRecordingSegmentsByUploadId: Map<
    string,
    Map<string, PersonalRecordingSegmentRecord>
  >;
  meetingSharesByShareKey: Map<string, MeetingShareRecord>;
  meetingSharesByMeetingKey: Map<string, MeetingShareByMeetingRecord>;
  askConversationsByKey: Map<string, AskConversation[]>;
  askMessagesByConversation: Map<string, AskMessage[]>;
  askSharesByGuild: Map<string, AskSharedConversation[]>;
  feedbackByTarget: Map<string, FeedbackRecord[]>;
  contactFeedback: ContactFeedbackRecord[];
  userSpeechSettings: Map<string, UserSpeechSettings>;
  chatTtsMonthlyUsage: Map<string, ChatTtsMonthlyUsage>;
  configOverrides: Map<string, ConfigOverrideRecord>;
  dictionaryEntriesByGuild: Map<string, DictionaryEntry[]>;
  dictionaryRevisionByGuild: Map<string, number>;
};

const MANAGE_GUILD = 1 << 5;
const ADMIN = 1 << 3;

const mockUser: AuthedProfile = {
  id: "211750261922725888",
  username: "MockUser",
  discriminator: "0001",
  avatar: null,
  email: "mock@chronote.gg",
  accessToken: "mock-access-token",
} as AuthedProfile;

function buildDefaultStore(): MockStore {
  const fixedNowIso = process.env.MOCK_FIXED_NOW;
  const fixedNowMs = fixedNowIso ? Date.parse(fixedNowIso) : Number.NaN;
  const baseNowMs = Number.isFinite(fixedNowMs) ? fixedNowMs : Date.now();
  const baseNowIso = new Date(baseNowMs).toISOString();
  const permissions = (BigInt(MANAGE_GUILD) | BigInt(ADMIN)).toString();
  const userGuilds: DiscordGuild[] = [
    {
      id: "1249723747896918109",
      name: "DDM",
      icon: null,
      permissions,
      owner: true,
    },
    {
      id: "111111111111111111",
      name: "Chronote Crew",
      icon: null,
      permissions,
      owner: false,
    },
  ];

  const botGuilds: DiscordGuild[] = userGuilds.map((guild) => ({
    id: guild.id,
    name: guild.name,
  }));

  const channelsByGuild = new Map<string, DiscordChannel[]>();
  channelsByGuild.set("1249723747896918109", [
    { id: mockVoiceChannels.general, name: "General", type: 2, position: 1 },
    {
      id: mockVoiceChannels.secondary,
      name: "PTT Only (DAZ)",
      type: 2,
      position: 2,
    },
    {
      id: mockVoiceChannels.tabletop,
      name: "Tabletop Voice",
      type: 2,
      position: 3,
    },
    { id: "text-1", name: "session-notes", type: 0, position: 1 },
    { id: "text-2", name: "campaign-info", type: 0, position: 2 },
    { id: "text-3", name: "roles", type: 0, position: 3 },
  ]);
  channelsByGuild.set("111111111111111111", [
    {
      id: mockVoiceChannels.otherGeneral,
      name: "General",
      type: 2,
      position: 1,
    },
    {
      id: mockVoiceChannels.otherRoom,
      name: "Raid Room",
      type: 2,
      position: 2,
    },
    { id: "text-a", name: "meeting-notes", type: 0, position: 1 },
    { id: "text-b", name: "announcements", type: 0, position: 2 },
  ]);

  const mockRoleId = (id: string) =>
    id === userGuilds[0].id ? "100000000000000821" : "100000000000000822";
  const rolesByGuild = new Map<string, DiscordRole[]>();
  const adminPermissions = BigInt(ADMIN).toString();
  userGuilds.forEach((guild) => {
    rolesByGuild.set(guild.id, [
      { id: guild.id, name: "@everyone", permissions: "0" },
      {
        id: mockRoleId(guild.id),
        name: "Chronote",
        permissions: adminPermissions,
      },
    ]);
  });

  const membersByGuild = new Map<string, DiscordGuildMember>();
  const botUserId = config.discord.clientId || "mock-bot";
  userGuilds.forEach((guild) => {
    membersByGuild.set(`${guild.id}#${botUserId}`, {
      user: { id: botUserId },
      joined_at: "2026-01-01T00:00:00.000Z",
      roles: [mockRoleId(guild.id)],
      permissions: adminPermissions,
    });
    membersByGuild.set(`${guild.id}#${mockUser.id}`, {
      user: { id: mockUser.id },
      roles: [mockRoleId(guild.id)],
      permissions: adminPermissions,
    });
  });

  const autoRecordByGuild = new Map<string, AutoRecordSettings[]>();
  autoRecordByGuild.set("1249723747896918109", [
    {
      guildId: "1249723747896918109",
      channelId: mockVoiceChannels.secondary,
      textChannelId: "text-1",
      enabled: true,
      recordAll: false,
      createdBy: mockUser.id,
      createdAt: baseNowIso,
      tags: ["campaign", "weekly"],
    },
  ]);

  const serverContexts = new Map<string, ServerContext>();
  serverContexts.set("1249723747896918109", {
    guildId: "1249723747896918109",
    context:
      "Weekly tabletop session with rotating GMs, focus on recaps and action items.",
    defaultNotesChannelId: "text-1",
    defaultTags: ["campaign", "recap"],
    liveVoiceEnabled: false,
    liveVoiceCommandsEnabled: false,
    askMembersEnabled: true,
    askSharingPolicy: "server",
    updatedAt: baseNowIso,
    updatedBy: mockUser.id,
  });

  const channelContexts = new Map<string, ChannelContext>();
  channelContexts.set(`${userGuilds[0].id}#${mockVoiceChannels.tabletop}`, {
    guildId: "1249723747896918109",
    channelId: mockVoiceChannels.tabletop,
    context: "Tabletop voice channel for D&D sessions and campaign recaps.",
    liveVoiceEnabled: true,
    liveVoiceCommandsEnabled: false,
    updatedAt: baseNowIso,
    updatedBy: mockUser.id,
  });

  const guildInstallers = new Map<string, GuildInstaller>();
  guildInstallers.set("1249723747896918109", {
    guildId: "1249723747896918109",
    installerId: mockUser.id,
    installedAt: baseNowIso,
  });

  const subscriptions = new Map<string, GuildSubscription>();
  const entitlementGrants = new Map<string, EntitlementGrant>();
  subscriptions.set("1249723747896918109", {
    guildId: "1249723747896918109",
    status: "active",
    tier: "basic",
    subscriptionType: "stripe",
    startDate: baseNowIso,
    nextBillingDate: new Date(
      baseNowMs + 1000 * 60 * 60 * 24 * 25,
    ).toISOString(),
    stripeCustomerId: "cus_mock_basic",
    stripeSubscriptionId: "sub_mock_basic",
    mode: "test",
  });
  subscriptions.set("111111111111111111", {
    guildId: "111111111111111111",
    status: "free",
    tier: "free",
    subscriptionType: "free",
    startDate: baseNowIso,
    mode: "test",
  });

  const paymentTransactions = new Map<string, PaymentTransaction>();
  const stripeWebhookEvents = new Map<string, StripeWebhookEvent>();
  const onboardingStates = new Map<string, OnboardingState>();
  const userSpeechSettings = new Map<string, UserSpeechSettings>();
  const chatTtsMonthlyUsage = new Map<string, ChatTtsMonthlyUsage>();
  const dictionaryEntriesByGuild = new Map<string, DictionaryEntry[]>();
  const dictionaryRevisionByGuild = new Map<string, number>();

  const configOverrides = buildMockConfigOverrides({
    serverContexts,
    channelContexts,
    autoRecordByGuild,
    userGuilds,
    userId: mockUser.id,
    now: baseNowIso,
  });

  dictionaryEntriesByGuild.set("1249723747896918109", [
    {
      guildId: "1249723747896918109",
      termKey: "chronote",
      term: "Chronote",
      definition: "Meeting Notes Bot brand name.",
      createdAt: baseNowIso,
      createdBy: mockUser.id,
      updatedAt: baseNowIso,
      updatedBy: mockUser.id,
    },
    {
      guildId: "1249723747896918109",
      termKey: "dynamodb",
      term: "DynamoDB",
      definition: "AWS key value and document database.",
      createdAt: baseNowIso,
      createdBy: mockUser.id,
      updatedAt: baseNowIso,
      updatedBy: mockUser.id,
    },
  ]);

  const { objectsByKey, meetingHistoryByGuild, feedbackByTarget } =
    buildMockMeetingHistory(mockUser, baseNowMs, baseNowIso);
  const meetingSharesByShareKey = new Map<string, MeetingShareRecord>();
  const meetingSharesByMeetingKey = new Map<
    string,
    MeetingShareByMeetingRecord
  >();
  const { askConversationsByKey, askMessagesByConversation, askSharesByGuild } =
    buildMockAskConversations(
      mockUser,
      baseNowMs,
      baseNowIso,
      meetingHistoryByGuild.get(userGuilds[0].id)?.[0]?.channelId_timestamp,
    );

  return {
    user: mockUser,
    userGuilds,
    botGuilds,
    channelsByGuild,
    rolesByGuild,
    membersByGuild,
    objectsByKey,
    autoRecordByGuild,
    serverContexts,
    channelContexts,
    guildInstallers,
    entitlementGrants,
    subscriptions,
    paymentTransactions,
    stripeWebhookEvents,
    renewalRecoveryRecords: new Map(),
    renewalRecoveryPointers: new Map(),
    billingChangeOperations: new Map(),
    billingChangeControls: new Map(),
    renewalOperations: new Map(),
    renewalControls: new Map(),
    purchaseAttempts: new Map(),
    deploymentControlRecords: new Map(),
    activeMeetingLeases: new Map(),
    offerUsages: new Map(),
    historicalOfferImports: new Map(),
    historyWriterBoundaries: new Map(),
    purchaseIncidents: new Map(),
    onboardingStates,
    meetingHistoryByGuild,
    personalMediaUploadsById: new Map<string, PersonalMediaUploadJobRecord>(),
    personalRecordingSegmentsByUploadId: new Map<
      string,
      Map<string, PersonalRecordingSegmentRecord>
    >(),
    meetingSharesByShareKey,
    meetingSharesByMeetingKey,
    askConversationsByKey,
    askMessagesByConversation,
    askSharesByGuild,
    feedbackByTarget,
    contactFeedback: [
      {
        feedbackId: "mock-contact-fb-1",
        type: "contact_feedback",
        source: "web",
        message: "This is a great tool! Would love to see more integrations.",
        contactEmail: "user@example.com",
        userId: mockUser.id,
        userTag: mockUser.username,
        displayName: mockUser.username,
        createdAt: baseNowIso,
      },
      {
        feedbackId: "mock-contact-fb-2",
        type: "contact_feedback",
        source: "discord",
        message:
          "Found a bug: meeting notes sometimes cut off mid-sentence when the meeting is very long.",
        contactDiscord: "BugReporter#1234",
        createdAt: new Date(baseNowMs - 86_400_000).toISOString(),
      },
    ] satisfies ContactFeedbackRecord[],
    userSpeechSettings,
    chatTtsMonthlyUsage,
    configOverrides,
    dictionaryEntriesByGuild,
    dictionaryRevisionByGuild,
  };
}

let store = buildDefaultStore();

export function getMockStore() {
  return store;
}

export function resetMockStore() {
  store = buildDefaultStore();
}

export function getMockUser() {
  return store.user;
}
