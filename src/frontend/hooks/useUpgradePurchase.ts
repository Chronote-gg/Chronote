import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  BasicIntroOffer,
  ExpectedIntroOffer,
  IntroOfferChoice,
  PaidTier,
} from "../../types/pricing";
import {
  resolvePurchaseSource,
  resolveRecordingLimitContext,
  recordingLimitAnalytics,
} from "../../utils/purchaseAnalytics";
import { useAuth } from "../contexts/AuthContext";
import { useGuildContext } from "../contexts/GuildContext";
import { useCheckoutAttempt } from "./useCheckoutAttempt";
import { useIntroOfferExpiry } from "./useIntroOfferExpiry";
import { useIntroOfferExposure } from "./useIntroOfferExposure";
import { track } from "../services/analytics";
import { buildApiUrl } from "../services/apiClient";
import { trpc } from "../services/trpc";
import { usePortalStore } from "../stores/portalStore";
import { prepareBillingCheckout } from "../utils/billingCheckout";
import { showBillingError } from "../utils/billingErrorNotification";
import {
  type BillingData,
  requiresStripeManagement,
} from "../utils/billingManagement";
import {
  buildPaidPlanLookup,
  resolveIntroOffer,
  resolvePaidPlan,
} from "../utils/pricing";

export type UpgradeRoute = "/upgrade" | "/upgrade/select-server";

function useUpgradeEntry(from: UpgradeRoute) {
  const navigate = useNavigate({ from });
  const search = useSearch({ strict: false });
  const { state: authState, loading: authLoading } = useAuth();
  const {
    guilds,
    loading: guildLoading,
    selectedGuildId,
    setSelectedGuildId,
    error: guildError,
    refresh,
  } = useGuildContext();
  const setLastServerId = usePortalStore((state) => state.setLastServerId);
  const [initialServerId] = useState(selectedGuildId);
  const selectedServerId = search.serverId ?? initialServerId;
  const [changingServer, setChangingServer] = useState(false);
  const [promoCode, setPromoCode] = useState(search.promo?.trim() ?? "");
  const interval = search.interval ?? "month";
  const source = resolvePurchaseSource(search.source);
  const limitContext = useMemo(
    () => resolveRecordingLimitContext(search),
    [search.limitType, search.limitSurface],
  );
  const eligibleGuilds = useMemo(
    () => guilds.filter((guild) => guild.canManage),
    [guilds],
  );
  const selectedServer = eligibleGuilds.find(
    (guild) => guild.id === selectedServerId,
  );
  const serverReady =
    authState === "authenticated" &&
    !guildLoading &&
    !guildError &&
    Boolean(selectedServer);

  return {
    from,
    navigate,
    search,
    authState,
    authLoading,
    selectedGuildId,
    setSelectedGuildId,
    setLastServerId,
    refresh,
    setChangingServer,
    promoCode,
    setPromoCode,
    interval,
    source,
    limitContext,
    server: {
      guildError,
      guildLoading,
      eligibleGuilds,
      selectedServerId,
      selectedServer,
      serverReady,
      changingServer,
    },
  };
}

type UpgradeEntry = ReturnType<typeof useUpgradeEntry>;

function upgradeOffers(
  interval: UpgradeEntry["interval"],
  liveOffers: ReturnType<typeof useIntroOfferExpiry>,
  basicPlan: ReturnType<typeof resolvePaidPlan>,
  frozenOffer: BasicIntroOffer | undefined,
  offerChoice: IntroOfferChoice,
) {
  const offer =
    frozenOffer ??
    resolveIntroOffer(
      interval === "year" ? liveOffers.annualIntroOffer : liveOffers.introOffer,
      basicPlan,
    );
  const shownOffer: BasicIntroOffer =
    offerChoice === "promotion" ? { status: "inactive" } : offer;
  const displayedOffer: ExpectedIntroOffer =
    shownOffer.status === "available" ? shownOffer.id : "none";
  return { offer, shownOffer, displayedOffer };
}

function useUpgradePricing(entry: UpgradeEntry) {
  const { from, search, interval, source, promoCode, limitContext } = entry;
  const { selectedServerId, serverReady, changingServer } = entry.server;
  const pricingQuery = trpc.pricing.plans.useQuery(undefined, {
    staleTime: 1000 * 60 * 5,
  });
  const billingQuery = trpc.billing.me.useQuery(
    { serverId: selectedServerId ?? undefined },
    { enabled: serverReady, retry: false },
  );
  const checkoutMutation = trpc.billing.checkout.useMutation();
  const portalMutation = trpc.billing.portal.useMutation();
  const planLookup = useMemo(
    () => buildPaidPlanLookup(pricingQuery.data?.plans ?? []),
    [pricingQuery.data],
  );
  const basicPlan = resolvePaidPlan(planLookup, "basic", interval);
  const proPlan = resolvePaidPlan(planLookup, "pro", interval);
  const billing =
    serverReady && !billingQuery.isError ? billingQuery.data : undefined;
  // A public quote is only for comparison. A selected server always uses its own eligibility.
  const publicPricing =
    from === "/upgrade" && entry.authState === "unauthenticated";
  const refreshEligibility = () =>
    serverReady
      ? Promise.allSettled([billingQuery.refetch(), pricingQuery.refetch()])
      : pricingQuery.refetch();
  const liveOffers = useIntroOfferExpiry(
    publicPricing ? pricingQuery.data : billing,
    refreshEligibility,
  );
  const offerChoice: IntroOfferChoice = promoCode.trim()
    ? (search.offerChoice ?? "automatic")
    : "automatic";
  const attemptIdentity = JSON.stringify([
    selectedServerId,
    search.plan,
    interval,
    offerChoice,
    promoCode.trim(),
    source,
    limitContext,
  ]);
  const checkoutAttempt = useCheckoutAttempt(
    attemptIdentity,
    refreshEligibility,
  );
  const { offer, shownOffer, displayedOffer } = upgradeOffers(
    interval,
    liveOffers,
    basicPlan,
    checkoutAttempt.attempt?.offer,
    offerChoice,
  );
  useIntroOfferExposure({
    offer: displayedOffer,
    entry: publicPricing
      ? "public"
      : `${from}:${selectedServerId ?? "unresolved"}`,
    surface: "upgrade",
    guildId: serverReady ? (selectedServerId ?? undefined) : undefined,
    enabled: publicPricing || (serverReady && !changingServer),
  });
  return {
    billing,
    billingQuery,
    pricingQuery,
    planLookup,
    basicPlan,
    proPlan,
    checkoutMutation,
    portalMutation,
    checkoutAttempt,
    offer,
    shownOffer,
    displayedOffer,
    offerChoice,
  };
}

type UpgradePricing = ReturnType<typeof useUpgradePricing>;

function subscriptionAccess(billing: BillingData | undefined) {
  const currentTier = billing?.tier;
  const isComped = billing?.billingSource === "manual_comp";
  const isForced = billing?.billingSource === "forced";
  const basicTierEligible =
    currentTier !== "pro" && (currentTier !== "basic" || isComped);
  const managementOnly =
    isForced ||
    (billing && requiresStripeManagement(billing)) ||
    (currentTier === "pro" && !isComped);
  return { basicTierEligible, managementOnly };
}

function checkoutReady(
  server: UpgradeEntry["server"],
  pricing: UpgradePricing,
  managementOnly: boolean,
) {
  const { serverReady, changingServer } = server;
  const { billing, billingQuery, pricingQuery, checkoutAttempt } = pricing;
  return (
    serverReady &&
    !changingServer &&
    Boolean(billing?.billingEnabled) &&
    !billingQuery.isFetching &&
    !pricingQuery.isError &&
    !pricingQuery.isFetching &&
    !managementOnly &&
    !checkoutAttempt.refreshing
  );
}

function upgradeEligibility(
  server: UpgradeEntry["server"],
  pricing: UpgradePricing,
) {
  const {
    billing,
    checkoutMutation,
    portalMutation,
    checkoutAttempt,
    basicPlan,
    proPlan,
    offer,
  } = pricing;
  const { basicTierEligible, managementOnly } = subscriptionAccess(billing);
  const checkoutFailed = Boolean(checkoutAttempt.attempt?.request);
  const busy = checkoutMutation.isPending || portalMutation.isPending;
  const purchaseReady =
    checkoutReady(server, pricing, managementOnly) && !busy && !checkoutFailed;

  return {
    basicTierEligible,
    managementOnly,
    busy,
    checkoutFailed,
    basicActionEnabled:
      purchaseReady &&
      Boolean(basicPlan) &&
      basicTierEligible &&
      offer.status !== "unavailable",
    proActionEnabled: purchaseReady && Boolean(proPlan),
  };
}

type UpgradeEligibility = ReturnType<typeof upgradeEligibility>;

function billingBlockReason(
  pricing: UpgradePricing,
  eligibility: UpgradeEligibility,
  requestedPlan: PaidTier,
  hasPrice: boolean,
) {
  const { billingQuery, billing, pricingQuery } = pricing;
  if (billingQuery.isError) return "billing_failed";
  if (billingQuery.isFetching || !billing) return undefined;
  if (!billing.billingEnabled) return "billing_disabled";
  if (eligibility.managementOnly) return "existing_billing";
  if (requestedPlan !== "pro" && !eligibility.basicTierEligible)
    return "current_plan";
  if (pricingQuery.isError) return "pricing_failed";
  if (pricingQuery.isLoading) return undefined;
  return hasPrice ? undefined : "price_missing";
}

function upgradeBlockReason(
  entry: UpgradeEntry,
  pricing: UpgradePricing,
  eligibility: UpgradeEligibility,
  requestedPlan: PaidTier,
) {
  const { authState, authLoading, interval } = entry;
  const {
    guildError,
    guildLoading,
    selectedServer,
    selectedServerId,
    changingServer,
  } = entry.server;
  const requestedPrice = resolvePaidPlan(
    pricing.planLookup,
    requestedPlan,
    interval,
  );
  if (authLoading) return undefined;
  if (authState !== "authenticated") return "auth_required";
  if (guildError) return "discovery_failed";
  if (guildLoading) return undefined;
  if (!selectedServer)
    return selectedServerId ? "unavailable_server" : "server_required";
  if (changingServer) return "server_required";
  return billingBlockReason(
    pricing,
    eligibility,
    requestedPlan,
    Boolean(requestedPrice),
  );
}

function useUpgradeAnalytics(
  entry: UpgradeEntry,
  pricing: UpgradePricing,
  eligibility: UpgradeEligibility,
) {
  const { search, source, interval, limitContext, promoCode } = entry;
  const { serverReady, selectedServerId } = entry.server;
  const { basicPlan, displayedOffer } = pricing;
  const { basicTierEligible, basicActionEnabled, proActionEnabled } =
    eligibility;
  const arrived = useRef(false);
  const readyStates = useRef(new Set<string>());
  const lastBlocked = useRef<string | undefined>(undefined);
  const requestedPlan =
    search.plan ?? (basicTierEligible && basicPlan ? "basic" : "pro");
  const blockedReason = upgradeBlockReason(
    entry,
    pricing,
    eligibility,
    requestedPlan,
  );
  useEffect(() => {
    if (arrived.current) return;
    arrived.current = true;
    track("upgrade_arrived", {
      source,
      ...recordingLimitAnalytics(limitContext ?? {}),
      event_version: 1,
      canceled: Boolean(search.canceled),
    });
  }, [source, search.canceled, limitContext]);
  useEffect(() => {
    const properties = {
      source,
      ...recordingLimitAnalytics(limitContext ?? {}),
      guild_id: serverReady ? selectedServerId : undefined,
      tier: requestedPlan,
      interval,
      promo_present: Boolean(promoCode.trim()),
      event_version: 1,
    };
    if (blockedReason && lastBlocked.current !== blockedReason) {
      track("upgrade_blocked", { ...properties, reason: blockedReason });
    }
    lastBlocked.current = blockedReason;
    const key = `${selectedServerId}:${requestedPlan}:${interval}:${source}:${displayedOffer}`;
    if (
      (requestedPlan === "basic" ? basicActionEnabled : proActionEnabled) &&
      !readyStates.current.has(key)
    ) {
      readyStates.current.add(key);
      track("upgrade_ready", {
        ...properties,
        offer: requestedPlan === "basic" ? displayedOffer : "none",
      });
    }
  }, [
    limitContext,
    blockedReason,
    source,
    serverReady,
    selectedServerId,
    requestedPlan,
    interval,
    promoCode,
    basicActionEnabled,
    proActionEnabled,
    displayedOffer,
  ]);
}

function upgradeAuthentication(
  entry: UpgradeEntry,
  offerChoice: IntroOfferChoice,
) {
  const { search, source, interval, limitContext, promoCode } = entry;
  const { selectedServerId } = entry.server;
  const intent = {
    ...search,
    limitType: limitContext?.limitType,
    limitSurface: limitContext?.limitSurface,
    source,
    serverId: selectedServerId ?? undefined,
    interval,
    promo: promoCode.trim() || undefined,
  };
  const params = new URLSearchParams();
  if (intent.serverId) params.set("serverId", intent.serverId);
  if (intent.plan) params.set("plan", intent.plan);
  params.set("source", source);
  if (limitContext) {
    params.set("limitType", limitContext.limitType);
    params.set("limitSurface", limitContext.limitSurface);
  }
  params.set("interval", intent.interval);
  if (intent.promo) params.set("promo", intent.promo);
  params.set("offerChoice", offerChoice);
  if (intent.canceled) params.set("canceled", "true");
  const returnUrl = `${window.location.origin}/upgrade/select-server?${params}`;
  const loginUrl = `${buildApiUrl("/auth/discord")}?redirect=${encodeURIComponent(returnUrl)}`;
  const handleAuthStarted = () =>
    track("upgrade_auth_started", {
      source,
      ...recordingLimitAnalytics(limitContext ?? {}),
      event_version: 1,
      promo_present: Boolean(intent.promo),
    });
  return { intent, returnUrl, loginUrl, handleAuthStarted };
}

const paidTierActionEnabled = (tier: PaidTier, basic: boolean, pro: boolean) =>
  tier === "basic" ? basic : pro;

export function useUpgradePurchase(from: UpgradeRoute) {
  const entry = useUpgradeEntry(from);
  const pricing = useUpgradePricing(entry);
  const eligibility = upgradeEligibility(entry.server, pricing);
  useUpgradeAnalytics(entry, pricing, eligibility);
  const {
    search,
    navigate,
    authState,
    authLoading,
    source,
    limitContext,
    interval,
    promoCode,
    setPromoCode,
    setChangingServer,
    selectedGuildId,
    setSelectedGuildId,
    setLastServerId,
  } = entry;
  const { serverReady, selectedServerId, changingServer } = entry.server;
  const {
    billing,
    billingQuery,
    pricingQuery,
    checkoutMutation,
    portalMutation,
    checkoutAttempt,
    offerChoice,
    offer,
    shownOffer,
    displayedOffer,
    basicPlan,
    proPlan,
    planLookup,
  } = pricing;
  const {
    basicActionEnabled,
    proActionEnabled,
    busy,
    checkoutFailed,
    managementOnly,
  } = eligibility;

  useEffect(() => setPromoCode(search.promo?.trim() ?? ""), [search.promo]);
  useEffect(() => {
    if (!serverReady || !selectedServerId) return;
    if (selectedGuildId !== selectedServerId)
      setSelectedGuildId(selectedServerId);
    setLastServerId(selectedServerId);
  }, [
    serverReady,
    selectedServerId,
    selectedGuildId,
    setSelectedGuildId,
    setLastServerId,
  ]);

  const { intent, loginUrl, returnUrl, handleAuthStarted } =
    upgradeAuthentication(entry, offerChoice);
  const chooseServer = (serverId: string) => {
    setChangingServer(false);
    navigate({ search: { ...intent, serverId } });
  };
  const handleCheckout = async (tier: PaidTier) => {
    if (authState === "unauthenticated") {
      const redirect = new URL(returnUrl);
      redirect.searchParams.set("plan", tier);
      handleAuthStarted();
      window.location.href = `${buildApiUrl("/auth/discord")}?redirect=${encodeURIComponent(redirect.toString())}`;
      return;
    }
    if (
      !selectedServerId ||
      !paidTierActionEnabled(tier, basicActionEnabled, proActionEnabled)
    )
      return;
    // The clicked tier travels with the request, never through a state update.
    await navigate({
      replace: true,
      search: { ...intent, plan: tier, canceled: undefined },
    });
    let attempt: ReturnType<typeof checkoutAttempt.begin> | null = null;
    try {
      const request = prepareBillingCheckout({
        serverId: selectedServerId,
        tier,
        interval,
        promotionCode: intent.promo,
        displayedOffer,
        offer,
        offerChoice,
        source,
        limitContext,
      });
      attempt = checkoutAttempt.begin(request, offer);
      const body = await checkoutMutation.mutateAsync(request);
      if (checkoutAttempt.isCurrent(attempt)) window.location.href = body.url;
    } catch (err) {
      if (attempt && checkoutAttempt.isCurrent(attempt))
        showBillingError(err, "checkout");
    }
  };
  const retryCheckout = () => {
    if (busy || !serverReady) return;
    void checkoutAttempt.retry(checkoutMutation.mutateAsync);
  };
  const handlePortal = async () => {
    if (!serverReady || !selectedServerId || busy) return;
    try {
      const body = await portalMutation.mutateAsync({
        serverId: selectedServerId,
      });
      window.location.href = body.url;
    } catch (err) {
      showBillingError(err, "portal");
    }
  };

  return {
    canceled: search.canceled,
    limitContext,
    busy,
    checkoutFailed,
    controlsDisabled: busy || checkoutFailed,
    auth: { authState, authLoading, loginUrl, handleAuthStarted },
    server: {
      ...entry.server,
      chooseServer,
      toggleServerPicker: () => setChangingServer(!changingServer),
      refreshServers: () => void entry.refresh(),
    },
    billing: {
      data: billing,
      managementOnly,
      isError: billingQuery.isError,
      retryBilling: () => void billingQuery.refetch(),
      handlePortal,
      portalPending: portalMutation.isPending,
      openBilling: (serverId: string) =>
        navigate({
          to: "/portal/server/$serverId/billing",
          params: { serverId },
        }),
    },
    plans: {
      interval,
      basicPlan,
      proPlan,
      planLookup,
      shownOffer,
      basicActionEnabled,
      proActionEnabled,
      handleCheckout,
      pricingError: pricingQuery.isError,
      pricingFetching: pricingQuery.isFetching,
      retryPricing: () => void pricingQuery.refetch(),
      changeInterval: (value: string) =>
        navigate({
          search: { ...intent, interval: value === "year" ? "year" : "month" },
        }),
    },
    promotion: {
      offer,
      offerChoice,
      promo: intent.promo,
      promoCode,
      setPromoCode,
      retryCheckout,
      refreshOffers: checkoutAttempt.refresh,
      changeOffer: (value: IntroOfferChoice) =>
        navigate({
          replace: true,
          search: { ...intent, offerChoice: value },
        }),
      savePromo: () => navigate({ replace: true, search: intent }),
    },
  };
}
