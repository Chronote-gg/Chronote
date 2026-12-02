import { resolveRenewalAccess } from "./renewalRecoveryAccess";
import { getSubscriptionRepository } from "../repositories/subscriptionRepository";
import {
  getBestActiveEntitlementGrantForGuild,
  highestTier,
  toPublicEntitlementGrant,
  type BillingSource,
  type PublicEntitlementGrant,
} from "./entitlementService";
import {
  getCachedGuildSubscription,
  setCachedGuildSubscription,
} from "./subscriptionCache";
import { config } from "./configService";
import { getGlobalConfigValues } from "./appConfigService";
import { CONFIG_KEYS } from "../config/keys";
import { FOUR_HOUR_MEETING_DURATION_MS } from "../constants";
import type { GuildSubscription } from "../types/db";

export { clearGuildSubscriptionCache } from "./subscriptionCache";

export type Tier = "free" | "basic" | "pro";

export interface TierLimits {
  maxMeetingDurationMs?: number;
  maxMeetingDurationPretty?: string;
  maxMeetingMinutesRolling?: number;
  maxChatTtsMessagesMonthly?: number;
  liveVoiceEnabled: boolean;
  imagesEnabled: boolean;
}

export interface ResolvedSubscription {
  tier: Tier;
  status: string; // raw Stripe status or "free"
  source: "stripe" | "forced" | "default" | "manual_comp";
  billingSource: BillingSource;
  stripeTier: Tier | null;
  grantTier: "basic" | "pro" | null;
  activeGrant: PublicEntitlementGrant | null;
}

const chatTtsLimits = {
  free: config.chatTts?.monthlyMessageLimitFree ?? 0,
  basic: config.chatTts?.monthlyMessageLimitBasic ?? 1000,
  pro: config.chatTts?.monthlyMessageLimitPro,
};

const DEFAULT_LIMITS: Record<Tier, TierLimits> = {
  free: {
    maxMeetingDurationMs: 90 * 60 * 1000, // 90 minutes
    maxMeetingDurationPretty: "90 minutes",
    maxMeetingMinutesRolling: 4 * 60,
    maxChatTtsMessagesMonthly: chatTtsLimits.free,
    liveVoiceEnabled: false,
    imagesEnabled: false,
  },
  basic: {
    maxMeetingDurationMs: 7_200_000,
    maxMeetingDurationPretty: "2 hours",
    maxMeetingMinutesRolling: 20 * 60,
    maxChatTtsMessagesMonthly: chatTtsLimits.basic,
    liveVoiceEnabled: true,
    imagesEnabled: true,
  },
  pro: {
    maxMeetingDurationMs: 7_200_000,
    maxMeetingDurationPretty: "2 hours",
    maxMeetingMinutesRolling: undefined,
    maxChatTtsMessagesMonthly: chatTtsLimits.pro,
    liveVoiceEnabled: true,
    imagesEnabled: true,
  },
};

const CACHE_TTL_MS = 5 * 60 * 1000;

export function getLimitsForTier(tier: Tier): TierLimits {
  return DEFAULT_LIMITS[tier];
}

/**
 * Chat-to-speech is gated by its monthly message quota, not by the live voice
 * entitlement. An explicit limit of 0 turns it off for the tier; undefined
 * means unlimited.
 */
export function isChatTtsAvailable(limits: TierLimits): boolean {
  return limits.maxChatTtsMessagesMonthly !== 0;
}

const paidStatuses = new Set(["active", "trialing", "past_due"]);

function resolveStripeTier(
  subscription: GuildSubscription | undefined,
): Tier | null {
  const status = subscription?.status || "free";
  const storedTier =
    subscription?.tier === "basic" || subscription?.tier === "pro"
      ? subscription.tier
      : null;
  if (!paidStatuses.has(status)) return null;
  return storedTier ?? "basic";
}

function resolveCacheExpiresAt(at: Date, activeGrantExpiresAt?: string) {
  const defaultExpiresAt = at.getTime() + CACHE_TTL_MS;
  if (!activeGrantExpiresAt) return defaultExpiresAt;
  const grantExpiresAt = Date.parse(activeGrantExpiresAt);
  if (!Number.isFinite(grantExpiresAt)) return defaultExpiresAt;
  return Math.min(defaultExpiresAt, grantExpiresAt);
}

function resolveForcedSubscription(): ResolvedSubscription | null {
  const forced = config.subscription.forceTier;
  if (forced !== "free" && forced !== "basic" && forced !== "pro") {
    return null;
  }
  return {
    tier: forced,
    status: forced,
    source: "forced",
    billingSource: "forced",
    stripeTier: null,
    grantTier: null,
    activeGrant: null,
  };
}

function resolveBillingSource(params: {
  effectiveTier: Tier;
  stripeTier: Tier | null;
  grantTier: "basic" | "pro" | null;
}): BillingSource {
  const { effectiveTier, stripeTier, grantTier } = params;
  if (!grantTier) return stripeTier ? "stripe" : "free";
  if (effectiveTier === grantTier && grantTier !== stripeTier) {
    return "manual_comp";
  }
  return stripeTier ? "stripe" : "manual_comp";
}

function buildResolvedSubscription(params: {
  status: string;
  stripeTier: Tier | null;
  grantTier: "basic" | "pro" | null;
  activeGrant: PublicEntitlementGrant | null;
}): ResolvedSubscription {
  const effectiveTier = highestTier(
    params.stripeTier ?? "free",
    params.grantTier ?? "free",
  );
  const billingSource = resolveBillingSource({
    effectiveTier,
    stripeTier: params.stripeTier,
    grantTier: params.grantTier,
  });
  return {
    tier: effectiveTier,
    status: billingSource === "manual_comp" ? "comped" : params.status,
    source: billingSource === "free" ? "default" : billingSource,
    billingSource,
    stripeTier: params.stripeTier,
    grantTier: params.grantTier,
    activeGrant: params.activeGrant,
  };
}

export async function resolveGuildSubscription(
  guildId: string,
  at = new Date(),
): Promise<ResolvedSubscription> {
  const forced = resolveForcedSubscription();
  if (forced) return forced;

  const cached = getCachedGuildSubscription<ResolvedSubscription>(
    guildId,
    at.getTime(),
  );
  if (cached) return cached;

  const stripeEnabled =
    Boolean(config.stripe.secretKey) &&
    config.subscription.stripeMode !== "disabled";
  const [subscription, activeGrant] = await Promise.all([
    stripeEnabled
      ? getSubscriptionRepository().get(guildId)
      : Promise.resolve(undefined),
    getBestActiveEntitlementGrantForGuild(guildId, at),
  ]);
  const status = subscription?.status || "free";
  const renewalAccess = stripeEnabled
    ? await resolveRenewalAccess(subscription, Math.floor(at.getTime() / 1000))
    : undefined;
  const stripeTier = renewalAccess
    ? renewalAccess.tier
    : resolveStripeTier(subscription);
  const grantTier = activeGrant?.tier ?? null;
  const publicGrant = toPublicEntitlementGrant(activeGrant, at);
  const sub = buildResolvedSubscription({
    status,
    stripeTier,
    grantTier,
    activeGrant: publicGrant,
  });
  setCachedGuildSubscription(
    guildId,
    sub,
    Math.min(
      resolveCacheExpiresAt(at, activeGrant?.expiresAt),
      renewalAccess?.expiresAt ?? Infinity,
    ),
  );
  return sub;
}

async function fourHourPilotEnabled(guildId: string): Promise<boolean> {
  const values = await getGlobalConfigValues({
    signal: AbortSignal.timeout(1000),
  }).catch((): Record<string, unknown> => ({}));
  const configured = values[CONFIG_KEYS.features.fourHourMeetingGuilds];
  return (
    typeof configured === "string" &&
    configured.split(/[\s,]+/).includes(guildId)
  );
}

export async function getGuildLimits(
  guildId: string | null,
  at = new Date(),
): Promise<{
  subscription: ResolvedSubscription;
  limits: TierLimits;
}> {
  if (!guildId) {
    return {
      subscription: {
        tier: "free",
        status: "free",
        source: "default",
        billingSource: "free",
        stripeTier: null,
        grantTier: null,
        activeGrant: null,
      },
      limits: DEFAULT_LIMITS.free,
    };
  }
  const subscription = await resolveGuildSubscription(guildId, at);
  const limits = getLimitsForTier(subscription.tier);
  if (subscription.tier !== "free" && (await fourHourPilotEnabled(guildId))) {
    return {
      subscription,
      limits: {
        ...limits,
        maxMeetingDurationMs: FOUR_HOUR_MEETING_DURATION_MS,
        maxMeetingDurationPretty: "4 hours",
      },
    };
  }
  return { subscription, limits };
}
