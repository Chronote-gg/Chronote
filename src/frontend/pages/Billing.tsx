import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Center, Loader, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../trpc/router";
import type {
  BasicIntroOffer,
  IntroOfferChoice,
  BillingInterval,
  PaidTier,
} from "../../types/pricing";
import {
  resolveRecordingLimitContext,
  recordingLimitAnalytics,
  resolvePurchaseSource,
} from "../../utils/purchaseAnalytics";
import BillingChangePanel from "../components/BillingChangePanel";
import BillingCurrentPlan from "../components/BillingCurrentPlan";
import BillingPlansSection from "../components/BillingPlansSection";
import BillingRenewalGrace from "../components/BillingRenewalGrace";
import CheckoutRecovery from "../components/CheckoutRecovery";
import PageHeader from "../components/PageHeader";
import RecordingPlanContext from "../components/RecordingPlanContext";
import Surface from "../components/Surface";
import { useGuildContext } from "../contexts/GuildContext";
import { useBillingChange } from "../hooks/useBillingChange";
import { useBillingRenewal } from "../hooks/useBillingRenewal";
import { useBillingRenewalRecovery } from "../hooks/useBillingRenewalRecovery";
import { useCheckoutAttempt } from "../hooks/useCheckoutAttempt";
import { useIntroOfferExpiry } from "../hooks/useIntroOfferExpiry";
import { useIntroOfferExposure } from "../hooks/useIntroOfferExposure";
import { track } from "../services/analytics";
import { trpc } from "../services/trpc";
import {
  prepareBillingCheckout,
  type CheckoutRequest,
} from "../utils/billingCheckout";
import { showBillingError } from "../utils/billingErrorNotification";
import {
  type BillingData,
  hasRenewalRecovery,
  isTerminalStripeHistory,
  requiresStripeManagement,
} from "../utils/billingManagement";
import {
  buildPaidPlanLookup,
  resolveIntroOffer,
  resolvePaidPlan,
} from "../utils/pricing";

type PlanTier = BillingData["tier"];
type RouterOutput = inferRouterOutputs<AppRouter>;

type BillingShellProps = {
  children: ReactNode;
  description?: string;
};

const DEFAULT_DESCRIPTION = "Manage subscriptions for the current server.";

const BillingShell = ({
  children,
  description = DEFAULT_DESCRIPTION,
}: BillingShellProps) => (
  <Stack gap="xl" w="100%" data-testid="billing-page">
    <PageHeader title="Billing" description={description} />
    {children}
  </Stack>
);

const BillingLoadingState = () => (
  <BillingShell>
    <Center py="xl">
      <Stack gap="xs" align="center">
        <Loader color="brand" />
        <Text c="dimmed">Loading billing info...</Text>
      </Stack>
    </Center>
  </BillingShell>
);

const BillingErrorState = ({ message }: { message: string }) => (
  <BillingShell>
    <Text c="red">{message}</Text>
  </BillingShell>
);

const BillingNoServerState = () => (
  <BillingShell>
    <Surface p="xl">
      <Stack gap="sm">
        <Text fw={600}>Select a server to view billing</Text>
        <Text c="dimmed" size="sm">
          Choose a server in the sidebar to see its subscription status.
        </Text>
      </Stack>
    </Surface>
  </BillingShell>
);

const BillingDisabledState = () => (
  <BillingShell description="Billing is disabled in this environment.">
    <Alert title="Billing disabled" color="yellow">
      Billing is not enabled in this environment.
    </Alert>
  </BillingShell>
);

function selectedIntroOffer(tier: PlanTier, offer: BasicIntroOffer) {
  return tier === "basic" && offer.status === "available" ? offer.id : "none";
}

type CheckoutReadiness = {
  canChange?: boolean;
  busy: boolean;
  refreshing: boolean;
  failedCheckout: CheckoutRequest | null;
  billingFetching: boolean;
  pricingFetching: boolean;
  pricingError: boolean;
  data: BillingData | null;
  tier: PaidTier;
  offer: BasicIntroOffer;
};

function checkoutIsBlocked({
  busy,
  refreshing,
  failedCheckout,
  billingFetching,
  pricingFetching,
  pricingError,
  data,
  tier,
  offer,
  canChange = false,
}: CheckoutReadiness): boolean {
  return Boolean(
    busy ||
    refreshing ||
    failedCheckout ||
    billingFetching ||
    pricingFetching ||
    pricingError ||
    (data && requiresStripeManagement(data) && !canChange) ||
    data?.billingSource === "forced" ||
    (tier === "basic" && offer.status === "unavailable"),
  );
}

function useBillingRoute() {
  const search = useSearch({ from: "/portal/server/$serverId/billing" });
  const navigate = useNavigate({ from: "/portal/server/$serverId/billing" });
  const interval = search.interval ?? "month";
  const source =
    search.source === undefined
      ? "portal_billing"
      : resolvePurchaseSource(search.source);
  const limitContext = useMemo(
    () => resolveRecordingLimitContext(search),
    [search.limitType, search.limitSurface],
  );
  const { serverId: routeServerId } = useParams({
    from: "/portal/server/$serverId/billing",
  });
  const [promoCode, setPromoCode] = useState(() => search.promo ?? "");
  const offerChoice = promoCode.trim()
    ? (search.offerChoice ?? "automatic")
    : "automatic";
  useEffect(() => setPromoCode(search.promo ?? ""), [search.promo]);
  return {
    search,
    navigate,
    interval,
    source,
    limitContext,
    routeServerId,
    promoCode,
    setPromoCode,
    offerChoice,
  };
}

function useBillingPricing(
  pricingData: RouterOutput["pricing"]["plans"] | undefined,
  data: BillingData | null,
  frozenOffer: BasicIntroOffer | null,
  interval: BillingInterval,
) {
  const paidPlans = pricingData?.plans ?? [];
  const planLookup = useMemo(() => buildPaidPlanLookup(paidPlans), [paidPlans]);
  const basicPlan = resolvePaidPlan(planLookup, "basic", interval);
  const proPlan = resolvePaidPlan(planLookup, "pro", interval);
  const normalPlan = resolvePaidPlan(
    planLookup,
    data?.tier === "pro" ? "pro" : "basic",
    "month",
  );
  const offer =
    frozenOffer ??
    resolveIntroOffer(
      interval === "year" ? data?.annualIntroOffer : data?.introOffer,
      basicPlan,
    );
  const hasAnnualPlans = paidPlans.some((plan) => plan.interval === "year");
  return { basicPlan, proPlan, normalPlan, planLookup, offer, hasAnnualPlans };
}

function useBillingEntryAnalytics({
  loading,
  error,
  data,
  selectedGuildId,
  source,
  limitContext,
}: {
  loading: boolean;
  error: string | null;
  data: BillingData | null;
  selectedGuildId: string | null;
  source: CheckoutRequest["source"];
  limitContext: ReturnType<typeof resolveRecordingLimitContext>;
}) {
  const arrivedServers = useRef(new Set<string>());
  useEffect(() => {
    if (
      loading ||
      error ||
      !data ||
      !selectedGuildId ||
      arrivedServers.current.has(selectedGuildId)
    )
      return;
    arrivedServers.current.add(selectedGuildId);
    track("billing_entry_arrived", {
      guild_id: selectedGuildId,
      source,
      ...recordingLimitAnalytics(limitContext ?? {}),
      current_tier: data.tier,
      event_version: 1,
    });
  }, [loading, error, data, selectedGuildId, source, limitContext]);
}

function useBillingQueries(routeServerId: string) {
  const { selectedGuildId, guilds, loading: guildLoading } = useGuildContext();
  const billingQuery = trpc.billing.me.useQuery(
    { serverId: selectedGuildId ?? undefined },
    { enabled: Boolean(selectedGuildId) },
  );
  const pricingQuery = trpc.pricing.plans.useQuery(undefined, {
    staleTime: 1000 * 60 * 5,
  });
  const serverName = useMemo(
    () =>
      guilds.find((g) => g.id === selectedGuildId)?.name || "Unknown server",
    [guilds, selectedGuildId],
  );
  const liveOffers = useIntroOfferExpiry(billingQuery.data, () =>
    Promise.allSettled([billingQuery.refetch(), pricingQuery.refetch()]),
  );
  const data = useMemo(
    () =>
      billingQuery.data
        ? {
            ...billingQuery.data,
            introOffer: liveOffers.introOffer,
            annualIntroOffer: liveOffers.annualIntroOffer,
          }
        : null,
    [billingQuery.data, liveOffers.introOffer, liveOffers.annualIntroOffer],
  );
  const loading =
    billingQuery.isLoading ||
    guildLoading ||
    Boolean(selectedGuildId && selectedGuildId !== routeServerId);
  const error = billingQuery.error ? "Unable to load billing status." : null;

  return {
    selectedGuildId,
    billingQuery,
    pricingQuery,
    serverName,
    data,
    loading,
    error,
  };
}

function useBillingOfferExposure({
  data,
  offer,
  offerChoice,
  routeServerId,
  selectedGuildId,
  loading,
  error,
  showPlans,
  setShowPlans,
}: {
  data: BillingData | null;
  offer: BasicIntroOffer;
  offerChoice: IntroOfferChoice;
  routeServerId: string;
  selectedGuildId: string | null;
  loading: boolean;
  error: string | null;
  showPlans: boolean;
  setShowPlans: (value: boolean) => void;
}) {
  const isFreeTier = data?.tier === "free";
  const displayedOffer =
    offer.status === "available" && offerChoice === "automatic"
      ? offer.id
      : "none";
  useIntroOfferExposure({
    offer: displayedOffer,
    entry: `portal_billing:${routeServerId}`,
    surface: "portal_billing",
    guildId: selectedGuildId ?? undefined,
    enabled: !loading && !error && showPlans,
  });

  useEffect(() => {
    if (isFreeTier) {
      setShowPlans(true);
    }
  }, [isFreeTier]);

  return displayedOffer;
}

function canSelectBillingChange(input: {
  tier: PlanTier;
  serverId: string | null;
  routeServerId: string;
  busy: boolean;
  pricingReady: boolean;
  offer: BasicIntroOffer;
}) {
  return Boolean(
    input.serverId &&
    input.serverId === input.routeServerId &&
    !input.busy &&
    (input.tier === "free" ||
      (input.pricingReady &&
        (input.tier === "pro" || input.offer.status !== "unavailable"))),
  );
}
function isChangePricingReady(
  input: {
    isFetching: boolean;
    isLoading: boolean;
    isError: boolean;
  },
  basic: ReturnType<typeof resolvePaidPlan>,
  pro: ReturnType<typeof resolvePaidPlan>,
) {
  return (
    !input.isFetching &&
    !input.isLoading &&
    !input.isError &&
    Boolean(basic && pro)
  );
}
function billingChangeAccess(
  data: BillingData | null,
  sameServer: boolean,
  payerCanManage: boolean | undefined,
  recoveryPending: boolean,
) {
  return {
    active: Boolean(data?.hasStripeBilling && sameServer && payerCanManage),
    canStart: Boolean(
      data && !isTerminalStripeHistory(data) && !recoveryPending,
    ),
  };
}
function billingRecoverySnapshot(
  data: BillingData | null,
  sameServer: boolean,
) {
  return {
    active: Boolean(data?.hasStripeBilling) && sameServer,
    view: data?.renewalRecovery,
  };
}
export function Billing() {
  const [showPlans, setShowPlans] = useState(false);
  const {
    search,
    navigate,
    interval,
    source,
    limitContext,
    routeServerId,
    promoCode,
    setPromoCode,
    offerChoice,
  } = useBillingRoute();
  const {
    selectedGuildId,
    billingQuery,
    pricingQuery,
    serverName,
    data,
    loading,
    error,
  } = useBillingQueries(routeServerId);
  const checkoutMutation = trpc.billing.checkout.useMutation();
  const portalMutation = trpc.billing.portal.useMutation();
  const renewal = useBillingRenewal({
    serverId: selectedGuildId,
    active: billingRecoverySnapshot(data, selectedGuildId === routeServerId)
      .active,
    onBillingChanged: () => billingQuery.refetch(),
  });
  const recovery = useBillingRenewalRecovery({
    serverId: selectedGuildId,
    ...billingRecoverySnapshot(data, selectedGuildId === routeServerId),
    onBillingChanged: () => billingQuery.refetch(),
  });
  const change = useBillingChange({
    serverId: selectedGuildId,
    ...billingChangeAccess(
      data,
      selectedGuildId === routeServerId,
      renewal.view?.canManageBilling,
      recovery.pending,
    ),
    onBillingChanged: () => renewal.onRetry(),
  });
  const attemptIdentity = JSON.stringify([
    routeServerId,
    interval,
    offerChoice,
    promoCode.trim(),
    source,
    limitContext,
  ]);
  const checkoutAttempt = useCheckoutAttempt(attemptIdentity, () =>
    Promise.allSettled([billingQuery.refetch(), pricingQuery.refetch()]),
  );
  const failedCheckout = checkoutAttempt.attempt?.request ?? null;
  const frozenOffer = checkoutAttempt.attempt?.offer ?? null;

  const { basicPlan, proPlan, normalPlan, planLookup, offer, hasAnnualPlans } =
    useBillingPricing(pricingQuery.data, data, frozenOffer, interval);
  const busy = [
    checkoutMutation.isPending,
    portalMutation.isPending,
    renewal.busy,
    recovery.busy,
    change.busy,
  ].some(Boolean);
  const isPortalPending = portalMutation.isPending;
  const displayedOffer = useBillingOfferExposure({
    data,
    offer,
    offerChoice,
    routeServerId,
    selectedGuildId,
    loading,
    error,
    showPlans,
    setShowPlans,
  });

  useBillingEntryAnalytics({
    loading,
    error,
    data,
    selectedGuildId,
    source,
    limitContext,
  });

  const changePricingReady = isChangePricingReady(
    pricingQuery,
    basicPlan,
    proPlan,
  );
  const canSelectChange = (tier: PlanTier) =>
    canSelectBillingChange({
      tier,
      serverId: selectedGuildId,
      routeServerId,
      busy,
      pricingReady: changePricingReady,
      offer,
    });
  const handleCheckout = async (tier: PlanTier) => {
    if (recovery.pending) return;
    if (change.enabled) {
      if (!canSelectChange(tier)) return;
      await change.select({
        tier,
        interval,
        expectedOffer: selectedIntroOffer(tier, offer),
      });
      return;
    }
    if (tier === "free") return;
    let attempt: ReturnType<typeof checkoutAttempt.begin> | null = null;
    try {
      if (!selectedGuildId || selectedGuildId !== routeServerId) return;
      if (
        checkoutIsBlocked({
          busy,
          canChange: change.enabled,
          refreshing: checkoutAttempt.refreshing,
          failedCheckout,
          billingFetching: billingQuery.isFetching,
          pricingFetching: pricingQuery.isFetching,
          pricingError: pricingQuery.isError,
          data,
          tier,
          offer,
        })
      )
        return;
      const plan = resolvePaidPlan(planLookup, tier, interval);
      if (!plan) {
        notifications.show({
          color: "red",
          title: "Pricing unavailable",
          message: "We could not find pricing for that plan. Please try again.",
        });
        return;
      }
      const promotionCode = promoCode.trim();
      const request = prepareBillingCheckout({
        serverId: selectedGuildId,
        tier,
        interval,
        promotionCode,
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
      if (attempt && checkoutAttempt.isCurrent(attempt)) {
        console.error(err);
        showBillingError(err, "checkout");
      }
    }
  };

  const routedSelection = useRef("");
  const routedChangeReady = search.plan ? canSelectChange(search.plan) : false;
  useEffect(() => {
    if (!search.plan || !change.enabled || !routedChangeReady) return;
    const key = JSON.stringify([routeServerId, search.plan, interval]);
    if (routedSelection.current === key) return;
    routedSelection.current = key;
    void handleCheckout(search.plan);
    void navigate({ replace: true, search: { ...search, plan: undefined } });
  }, [search.plan, change.enabled, routeServerId, interval, routedChangeReady]);

  const handlePortal = async () => {
    try {
      if (!selectedGuildId || selectedGuildId !== routeServerId) return;
      if (busy) return;
      const body = await portalMutation.mutateAsync({
        serverId: selectedGuildId,
      });
      window.location.href = body.url;
    } catch (err) {
      console.error(err);
      showBillingError(err, "portal");
    }
  };

  const changeInterval = (value: BillingInterval) =>
    navigate({
      replace: true,
      search: {
        ...search,
        interval: value,
        promo: promoCode.trim() || undefined,
      },
    });
  const changePromo = (value: string) => {
    setPromoCode(value);
    navigate({
      replace: true,
      search: { ...search, promo: value.trim() || undefined },
    });
  };
  const changeOffer = (value: IntroOfferChoice) =>
    navigate({ replace: true, search: { ...search, offerChoice: value } });
  const expandPlans = () => setShowPlans(true);
  const togglePlans = () => setShowPlans((prev) => !prev);
  const refreshOffers = () => checkoutAttempt.refresh();
  const retryCheckout = () => {
    if (busy || !selectedGuildId || selectedGuildId !== routeServerId) return;
    void checkoutAttempt.retry(checkoutMutation.mutateAsync);
  };

  if (loading) {
    return <BillingLoadingState />;
  }

  if (error) {
    return <BillingErrorState message={error} />;
  }

  if (!data) {
    return <BillingNoServerState />;
  }

  if (!data.billingEnabled) {
    return <BillingDisabledState />;
  }

  return (
    <BillingShell>
      <RecordingPlanContext context={limitContext} />
      <BillingRenewalGrace
        key={selectedGuildId}
        recovery={recovery}
        serverName={serverName}
        onUpdatePaymentMethod={handlePortal}
        grantTier={data.grantTier}
      />
      <BillingCurrentPlan
        data={data}
        serverName={serverName}
        isPortalPending={isPortalPending}
        selectedGuildId={selectedGuildId}
        busy={busy}
        onPortal={handlePortal}
        normalPlan={normalPlan}
        renewal={renewal}
      />
      {!hasRenewalRecovery(data) ? (
        <BillingChangePanel change={change} serverName={serverName} />
      ) : null}
      <BillingPlansSection
        canChange={change.enabled}
        data={data}
        interval={interval}
        onIntervalChange={changeInterval}
        hasAnnualPlans={hasAnnualPlans}
        showPlans={showPlans}
        onExpandPlans={expandPlans}
        onTogglePlans={togglePlans}
        onCheckout={handleCheckout}
        promoCode={promoCode}
        onPromoCodeChange={changePromo}
        basicPlan={basicPlan}
        proPlan={proPlan}
        offer={offer}
        offerChoice={offerChoice}
        onOfferChoiceChange={changeOffer}
        busy={[
          busy,
          billingQuery.isFetching,
          pricingQuery.isFetching,
          checkoutAttempt.refreshing,
        ].some(Boolean)}
        checkoutBlocked={[
          recovery.pending,
          Boolean(failedCheckout),
          pricingQuery.isError,
          Boolean(change.pending),
        ].some(Boolean)}
      />
      <CheckoutRecovery
        offer={offer}
        checkoutFailed={Boolean(failedCheckout)}
        retryDisabled={busy}
        refreshDisabled={busy}
        onRetry={retryCheckout}
        onRefresh={refreshOffers}
      />
    </BillingShell>
  );
}

export default Billing;
