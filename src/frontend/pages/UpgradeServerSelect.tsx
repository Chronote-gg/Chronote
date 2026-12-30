import {
  Alert,
  Avatar,
  Box,
  Button,
  Container,
  Group,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconArrowRight } from "@tabler/icons-react";
import type { PaidTier } from "../../types/pricing";
import BasicIntroTerms from "../components/BasicIntroTerms";
import CheckoutRecovery, {
  IntroOfferAvailability,
} from "../components/CheckoutRecovery";
import IntroPromotionChoice from "../components/IntroPromotionChoice";
import PricingCard from "../components/PricingCard";
import RecordingPlanContext from "../components/RecordingPlanContext";
import ServerPicker from "../components/ServerPicker";
import Surface from "../components/Surface";
import {
  useUpgradePurchase,
  type UpgradeRoute,
} from "../hooks/useUpgradePurchase";
import {
  type BillingData,
  isTerminalStripeHistory,
} from "../utils/billingManagement";
import {
  billingLabelForInterval,
  formatPlanPrice,
  introOfferPrice,
  meetingLengthFeature,
} from "../utils/pricing";
import classes from "./UpgradeServerSelect.module.css";

type UpgradePurchase = ReturnType<typeof useUpgradePurchase>;

const FEATURES = {
  free: [
    "4 recording hours per rolling week",
    meetingLengthFeature("free"),
    "Ask across accessible meeting history",
  ],
  basic: [
    "20 recording hours per rolling week",
    meetingLengthFeature("basic"),
    "Ask across accessible meeting history",
    "Live voice mode",
  ],
  pro: [
    "No weekly recording limit",
    meetingLengthFeature("pro"),
    "Ask across accessible meeting history",
    "Live voice mode",
  ],
};

const currentPaidPlanBadge = (
  currentTier: string | undefined,
  tier: PaidTier,
) => (currentTier === tier ? "Current plan" : undefined);

const upgradeActionDisabled = (
  anonymous: boolean,
  loading: boolean,
  hasPrice: boolean,
  fetching: boolean,
  allowed: boolean,
) => (anonymous ? loading || !hasPrice || fetching : !allowed);

function currentPlan(billing: BillingData | undefined) {
  const currentTier = billing?.tier;
  const isComped = billing?.billingSource === "manual_comp";
  const isForced = billing?.billingSource === "forced";
  return currentTier
    ? `Current plan: ${{ free: "Free", basic: "Basic", pro: "Pro" }[currentTier]}${isComped ? " (complimentary)" : isForced ? " (environment override)" : ""}`
    : "Checking current plan...";
}

function UpgradeServerPicker({
  server,
  auth,
}: Pick<UpgradePurchase, "server" | "auth">) {
  const {
    guildError,
    guildLoading,
    eligibleGuilds,
    selectedServerId,
    selectedServer,
    serverReady,
    changingServer,
    refreshServers,
    chooseServer,
  } = server;
  const { loginUrl, handleAuthStarted } = auth;
  if (guildError) {
    const needsLogin = guildError === "auth";
    const guildErrorText = needsLogin
      ? "Reconnect Discord to load servers you manage."
      : guildError;
    return (
      <Alert color="red" title="Servers unavailable">
        <Stack gap="sm">
          <Text size="sm">{guildErrorText}</Text>
          <Group>
            <Button size="sm" variant="light" onClick={refreshServers}>
              Retry servers
            </Button>
            {needsLogin && (
              <Button
                size="sm"
                component="a"
                href={loginUrl}
                onClick={handleAuthStarted}
              >
                Reconnect Discord
              </Button>
            )}
          </Group>
        </Stack>
      </Alert>
    );
  }
  if (serverReady && !changingServer) return null;
  const pickerTitle = guildLoading
    ? "Loading your servers..."
    : selectedServerId && !selectedServer
      ? "That server is unavailable"
      : "Choose your server";
  const pickerDescription =
    selectedServerId && !selectedServer && !guildLoading
      ? "It may belong to another account, or you may not have Manage Server permission. Choose a server below or switch your Discord account."
      : "Only servers you manage can be upgraded.";
  return (
    <>
      <Text fw={600}>{pickerTitle}</Text>
      <Text size="sm" c="dimmed">
        {pickerDescription}
      </Text>
      <ServerPicker
        guilds={eligibleGuilds}
        loading={guildLoading}
        selectedGuildId={selectedServerId}
        onSelect={chooseServer}
        actionLabel={() => "Select server"}
        emptyTitle="No eligible servers"
        emptyDescription="You need Manage Server permission to upgrade a server."
        searchPlaceholder="Search managed servers"
        rootTestId="upgrade-server-select"
        cardTestId="upgrade-server-card"
        actionTestId="upgrade-server-open"
      />
    </>
  );
}

function UpgradeBillingManagement({
  billing,
  serverId,
  busy,
}: Pick<UpgradePurchase, "billing" | "busy"> & { serverId: string }) {
  const { data, managementOnly, handlePortal, portalPending, openBilling } =
    billing;
  if (!data || !(data.canManageBillingPortal || managementOnly)) return null;
  const terminalHistory = isTerminalStripeHistory(data);
  const billingManagementMessage = terminalHistory
    ? "Billing history and payment methods remain available."
    : managementOnly
      ? "Review this server’s existing plan in its billing settings."
      : "Existing subscription changes remain subject to billing confirmation.";
  const billingManagementAction = terminalHistory
    ? "View billing history"
    : "Manage billing";
  return (
    <Stack gap="sm">
      <Text size="sm">{billingManagementMessage}</Text>
      <Group>
        {data.canManageBillingPortal && (
          <Button
            variant="light"
            onClick={handlePortal}
            loading={portalPending}
            disabled={busy}
          >
            {billingManagementAction}
          </Button>
        )}
        <Button variant="subtle" onClick={() => openBilling(serverId)}>
          Open server billing
        </Button>
      </Group>
    </Stack>
  );
}

function UpgradeServerPanel({
  server,
  billing,
  auth,
  busy,
  controlsDisabled,
}: Pick<
  UpgradePurchase,
  "server" | "billing" | "auth" | "busy" | "controlsDisabled"
>) {
  const { serverReady, selectedServer, changingServer, toggleServerPicker } =
    server;
  const { data, retryBilling } = billing;
  const serverIcon = selectedServer?.icon
    ? `https://cdn.discordapp.com/icons/${selectedServer.id}/${selectedServer.icon}.png`
    : undefined;
  return (
    <Surface p="lg">
      <Stack gap="md">
        {serverReady && (
          <Group justify="space-between">
            <Group wrap="nowrap" style={{ minWidth: 0 }}>
              <Avatar src={serverIcon} radius="md">
                {selectedServer?.name.slice(0, 1)}
              </Avatar>
              <Stack gap={2} style={{ minWidth: 0 }}>
                <Text fw={600} style={{ overflowWrap: "anywhere" }}>
                  {selectedServer?.name}
                </Text>
                <Text size="sm" c="dimmed">
                  {currentPlan(data)}
                </Text>
              </Stack>
            </Group>
            <Button
              variant="subtle"
              size="sm"
              disabled={controlsDisabled}
              onClick={toggleServerPicker}
            >
              {changingServer ? "Keep this server" : "Change server"}
            </Button>
          </Group>
        )}
        <UpgradeServerPicker server={server} auth={auth} />
        {serverReady && billing.isError && (
          <Alert color="red" title="Billing status unavailable">
            <Stack gap="sm">
              <Text size="sm">
                We couldn’t check this server’s current plan.
              </Text>
              <Button size="sm" variant="light" onClick={retryBilling}>
                Retry billing
              </Button>
            </Stack>
          </Alert>
        )}
        {data && !data.billingEnabled && (
          <Alert color="yellow" title="Billing disabled">
            Billing is not enabled in this environment.
          </Alert>
        )}
        {selectedServer && (
          <UpgradeBillingManagement
            billing={billing}
            serverId={selectedServer.id}
            busy={busy}
          />
        )}
      </Stack>
    </Surface>
  );
}

function UpgradePlanCards({
  plans,
  billing,
  auth,
  promotion,
}: Pick<UpgradePurchase, "plans" | "billing" | "auth" | "promotion">) {
  const {
    basicPlan,
    proPlan,
    shownOffer,
    interval,
    pricingFetching,
    basicActionEnabled,
    proActionEnabled,
    handleCheckout,
  } = plans;
  const { authState, authLoading } = auth;
  const currentTier = billing.data?.tier;
  const isComped = billing.data?.billingSource === "manual_comp";
  return (
    <div className={classes.plans} data-testid="upgrade-plans">
      <PricingCard
        name="Basic"
        price={introOfferPrice(shownOffer, basicPlan, interval)}
        description="For regular meetings."
        features={FEATURES.basic}
        highlighted
        badge={currentPaidPlanBadge(currentTier, "basic")}
        billingLabel={
          promotion.offerChoice === "promotion"
            ? "Promotion price confirmed at checkout"
            : billingLabelForInterval(interval)
        }
        terms={<BasicIntroTerms offer={shownOffer} />}
        introOffer={shownOffer}
        cta={
          currentTier === "basic" && !isComped
            ? "Current plan"
            : "Continue with Basic"
        }
        ctaDisabled={upgradeActionDisabled(
          authState === "unauthenticated",
          authLoading,
          Boolean(basicPlan) && shownOffer.status !== "unavailable",
          pricingFetching,
          basicActionEnabled,
        )}
        ctaProps={{
          variant: "filled",
          onClick: () => void handleCheckout("basic"),
          rightSection: <IconArrowRight size={16} />,
        }}
        testId="upgrade-plan-basic"
      />
      <PricingCard
        name="Pro"
        price={formatPlanPrice(proPlan, interval)}
        description="For busy servers."
        features={FEATURES.pro}
        badge={currentPaidPlanBadge(currentTier, "pro")}
        billingLabel={billingLabelForInterval(interval)}
        cta="Continue with Pro"
        ctaDisabled={upgradeActionDisabled(
          authState === "unauthenticated",
          authLoading,
          Boolean(proPlan),
          pricingFetching,
          proActionEnabled,
        )}
        ctaProps={{
          variant: "outline",
          onClick: () => void handleCheckout("pro"),
          rightSection: <IconArrowRight size={16} />,
        }}
        testId="upgrade-plan-pro"
      />
      <PricingCard
        name="Free"
        price="$0"
        description="For occasional meetings."
        features={FEATURES.free}
        badge={
          currentTier === "free" && !billing.data?.hasStripeBilling
            ? "Current plan"
            : "Free plan"
        }
        billingLabel="Always free"
        tone="soft"
        testId="upgrade-plan-free"
      />
    </div>
  );
}

function UpgradePromotion({
  promotion,
  controlsDisabled,
}: Pick<UpgradePurchase, "promotion" | "controlsDisabled">) {
  const {
    offer,
    offerChoice,
    promo,
    promoCode,
    setPromoCode,
    changeOffer,
    savePromo,
  } = promotion;
  return (
    <>
      {offer.status === "available" && promo && (
        <IntroPromotionChoice
          choice={offerChoice}
          disabled={controlsDisabled}
          onChange={changeOffer}
        />
      )}
      <Box component="details" open={promo ? true : undefined}>
        <Text component="summary" size="sm" style={{ cursor: "pointer" }}>
          Have a code?{promo ? " (code entered)" : ""}
        </Text>
        <TextInput
          mt="sm"
          maw={360}
          label="Promo code"
          className="ph-no-capture"
          value={promoCode}
          disabled={controlsDisabled}
          onChange={(event) => setPromoCode(event.currentTarget.value)}
          onBlur={savePromo}
          description="Eligibility and discounts are confirmed at checkout."
        />
      </Box>
    </>
  );
}

function UpgradePeriod({
  plans,
  controlsDisabled,
}: Pick<UpgradePurchase, "plans" | "controlsDisabled">) {
  const { interval, planLookup, changeInterval, pricingError, retryPricing } =
    plans;
  return (
    <>
      <Stack gap="xs" align="center">
        <SegmentedControl
          aria-label="Billing period"
          data-testid="upgrade-billing-period"
          classNames={{
            root: classes.billingPeriod,
            control: classes.control,
            label: classes.label,
          }}
          size="sm"
          radius="md"
          color="brand"
          withItemsBorders={false}
          value={interval}
          onChange={changeInterval}
          data={[
            { label: "Monthly", value: "month" },
            {
              label: "Annual",
              value: "year",
              disabled: !planLookup.basic.year && !planLookup.pro.year,
            },
          ]}
          disabled={controlsDisabled}
        />
      </Stack>
      {pricingError && (
        <Alert color="red" title="Pricing unavailable">
          <Stack gap="sm">
            <Text size="sm">Please try again before continuing.</Text>
            <Button size="sm" variant="light" onClick={retryPricing}>
              Retry pricing
            </Button>
          </Stack>
        </Alert>
      )}
    </>
  );
}

export default function UpgradeServerSelect({
  from = "/upgrade/select-server",
}: {
  from?: UpgradeRoute;
}) {
  const {
    auth,
    server,
    billing,
    plans,
    promotion,
    limitContext,
    canceled,
    busy,
    checkoutFailed,
    controlsDisabled,
  } = useUpgradePurchase(from);
  const { authState, authLoading, loginUrl, handleAuthStarted } = auth;
  const { offer, retryCheckout, refreshOffers } = promotion;
  return (
    <Container
      className={classes.purchase}
      size={1040}
      py={{ base: "md", md: "xl" }}
      px={0}
      style={{ containerType: "inline-size" }}
    >
      <Stack gap="md" data-testid="upgrade-purchase">
        <Stack gap="xs">
          <Title
            order={1}
            fz={{ base: 30, md: 42 }}
            lh={1.15}
            style={{ letterSpacing: "-0.025em", textWrap: "balance" }}
          >
            Upgrade your plan
          </Title>
          <Text c="dimmed">
            One subscription covers everyone in a server you manage.
          </Text>
        </Stack>
        <RecordingPlanContext context={limitContext} />
        {canceled && (
          <Alert color="gray" title="Checkout canceled">
            Your plan options are still here when you are ready to continue.
          </Alert>
        )}
        {authState === "authenticated" && (
          <UpgradeServerPanel
            server={server}
            billing={billing}
            auth={auth}
            busy={busy}
            controlsDisabled={controlsDisabled}
          />
        )}
        <Stack gap="md">
          <UpgradePeriod plans={plans} controlsDisabled={controlsDisabled} />
          <UpgradePlanCards
            plans={plans}
            billing={billing}
            auth={auth}
            promotion={promotion}
          />
          <IntroOfferAvailability offer={offer} />
          <CheckoutRecovery
            offer={offer}
            checkoutFailed={checkoutFailed}
            retryDisabled={busy || !server.serverReady}
            refreshDisabled={busy}
            onRetry={retryCheckout}
            onRefresh={refreshOffers}
          />
          {!billing.managementOnly && (
            <UpgradePromotion
              promotion={promotion}
              controlsDisabled={controlsDisabled}
            />
          )}
          <Text size="sm" c="dimmed">
            Prices are per server. Payment is handled securely by Stripe. Any
            available changes and discounts are confirmed before payment.
          </Text>
        </Stack>
        {authState !== "authenticated" && (
          <Surface p="md">
            <Stack gap="sm" align="flex-start">
              <Text fw={600}>Connect Discord to choose your server</Text>
              <Text size="sm" c="dimmed">
                One subscription covers everyone in a server you manage.
              </Text>
              <Button
                component="a"
                href={loginUrl}
                onClick={handleAuthStarted}
                loading={authLoading}
                rightSection={<IconArrowRight size={16} />}
              >
                Connect Discord
              </Button>
            </Stack>
          </Surface>
        )}
      </Stack>
    </Container>
  );
}
