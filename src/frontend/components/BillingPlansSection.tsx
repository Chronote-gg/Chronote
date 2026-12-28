import {
  Button,
  Collapse,
  Divider,
  Group,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import type {
  BasicIntroOffer,
  BillingInterval,
  IntroOfferChoice,
  PaidTier,
} from "../../types/pricing";
import {
  type BillingData,
  hasRenewalRecovery,
  isTerminalStripeHistory,
  requiresStripeManagement,
} from "../utils/billingManagement";
import {
  billingLabelForInterval,
  formatPlanPrice,
  introOfferPrice,
  meetingLengthFeature,
  type resolvePaidPlan,
} from "../utils/pricing";
import { uiBorders, uiColors } from "../uiTokens";
import classes from "../pages/UpgradeServerSelect.module.css";
import BasicIntroTerms from "./BasicIntroTerms";
import { IntroOfferAvailability } from "./CheckoutRecovery";
import IntroPromotionChoice from "./IntroPromotionChoice";
import PricingCard from "./PricingCard";
import Surface from "./Surface";

type BillingPlansProps = {
  data: BillingData;
  interval: BillingInterval;
  onIntervalChange: (value: BillingInterval) => void;
  hasAnnualPlans: boolean;
  showPlans: boolean;
  onExpandPlans: () => void;
  onTogglePlans: () => void;
  onCheckout: (tier: BillingData["tier"]) => void;
  canChange: boolean;
  promoCode: string;
  onPromoCodeChange: (value: string) => void;
  basicPlan: ReturnType<typeof resolvePaidPlan>;
  proPlan: ReturnType<typeof resolvePaidPlan>;
  offer: BasicIntroOffer;
  offerChoice: IntroOfferChoice;
  onOfferChoiceChange: (choice: IntroOfferChoice) => void;
  busy: boolean;
  checkoutBlocked: boolean;
};

function basicPlanCta(data: BillingData, isComped: boolean): string {
  if (isTerminalStripeHistory(data) && !isComped) return "Get Basic again";
  const basicCta =
    data.tier === "basic"
      ? isComped
        ? "Start paying for Basic"
        : "Current plan"
      : data.tier === "pro"
        ? "Included in Pro"
        : "Upgrade to Basic";
  return basicCta;
}
function proPlanCta(data: BillingData, isComped: boolean): string {
  if (isTerminalStripeHistory(data) && !isComped && hasRenewalRecovery(data))
    return "Get Pro again";
  const proCta =
    data.tier === "pro"
      ? isComped
        ? "Start paying for Pro"
        : "Current plan"
      : "Upgrade to Pro";
  return proCta;
}
function currentBasicBlocksPurchase(
  data: BillingData,
  isComped: boolean,
  canChange: boolean,
  interval: BillingInterval,
): boolean {
  return (
    (data.tier === "pro" && !canChange && !isTerminalStripeHistory(data)) ||
    (data.tier === "basic" &&
      !isTerminalStripeHistory(data) &&
      !isComped &&
      (!canChange ||
        (data.subscriptionDetails?.status === "available" &&
          data.subscriptionDetails.interval === interval)))
  );
}
function basicPlanDisabled(
  data: BillingData,
  basicPlan: ReturnType<typeof resolvePaidPlan>,
  busy: boolean,
  checkoutBlocked: boolean,
  offer: BasicIntroOffer,
  isComped: boolean,
  canChange = false,
  interval: BillingInterval = "month",
): boolean {
  const basicDisabled =
    !basicPlan ||
    (requiresStripeManagement(data) && !canChange) ||
    data.billingSource === "forced" ||
    busy ||
    checkoutBlocked ||
    offer.status === "unavailable" ||
    currentBasicBlocksPurchase(data, isComped, canChange, interval);
  return basicDisabled;
}
function proPlanDisabled(
  data: BillingData,
  proPlan: ReturnType<typeof resolvePaidPlan>,
  busy: boolean,
  checkoutBlocked: boolean,
  isComped: boolean,
  canChange = false,
  interval: BillingInterval = "month",
): boolean {
  const proDisabled =
    !proPlan ||
    (requiresStripeManagement(data) && !canChange) ||
    data.billingSource === "forced" ||
    busy ||
    checkoutBlocked ||
    (data.tier === "pro" &&
      !isTerminalStripeHistory(data) &&
      !isComped &&
      (!canChange ||
        (data.subscriptionDetails?.status === "available" &&
          data.subscriptionDetails.interval === interval)));
  return proDisabled;
}

type BillingPlanCardsProps = Pick<
  BillingPlansProps,
  | "data"
  | "interval"
  | "basicPlan"
  | "proPlan"
  | "offer"
  | "busy"
  | "checkoutBlocked"
  | "onCheckout"
  | "canChange"
> & { shownOffer: BasicIntroOffer };

function freePlanAction(
  data: BillingPlanCardsProps["data"],
  canChange: boolean,
  busy: boolean,
  checkoutBlocked: boolean,
) {
  return {
    cta:
      data.tier === "free"
        ? "Current plan"
        : canChange
          ? "Switch to Free"
          : "Available",
    ctaDisabled:
      data.tier !== "free" && (!canChange || busy || checkoutBlocked),
  };
}
function BillingPlanCards({
  data,
  interval,
  basicPlan,
  proPlan,
  offer,
  busy,
  checkoutBlocked,
  onCheckout,
  shownOffer,
  canChange,
}: BillingPlanCardsProps) {
  const isComped = data.billingSource === "manual_comp";
  const basicCta = canChange ? "Review Basic" : basicPlanCta(data, isComped);
  const proCta = canChange ? "Review Pro" : proPlanCta(data, isComped);
  const basicDisabled = basicPlanDisabled(
    data,
    basicPlan,
    busy,
    checkoutBlocked,
    offer,
    isComped,
    canChange,
    interval,
  );
  const proDisabled = proPlanDisabled(
    data,
    proPlan,
    busy,
    checkoutBlocked,
    isComped,
    canChange,
    interval,
  );
  const freeAction = freePlanAction(data, canChange, busy, checkoutBlocked);
  const checkoutBasic = () => onCheckout("basic");
  const checkoutPro = () => onCheckout("pro");
  return (
    <div className={classes.plans}>
      <PricingCard
        name="Free"
        price="$0"
        description="Lightweight coverage for smaller servers."
        features={[
          "4 recording hours per rolling week",
          meetingLengthFeature("free"),
          "Ask across accessible meeting history",
          "Notes, tags, and summaries",
        ]}
        cta={freeAction.cta}
        ctaDisabled={freeAction.ctaDisabled}
        ctaProps={{
          variant: data.tier === "free" ? "light" : "outline",
          onClick: () => onCheckout("free"),
        }}
        badge={data.tier === "free" ? "Current plan" : "Free forever"}
        billingLabel="Always free"
        testId="billing-plan-free"
      />
      <PricingCard
        name="Basic"
        price={introOfferPrice(shownOffer, basicPlan, interval)}
        description="Record longer meetings."
        features={[
          "20 recording hours per rolling week",
          meetingLengthFeature("basic"),
          "Ask across accessible meeting history",
          "Live voice mode",
        ]}
        cta={basicCta}
        ctaDisabled={basicDisabled}
        ctaProps={
          basicDisabled
            ? { variant: "light" }
            : { variant: "filled", onClick: checkoutBasic }
        }
        highlighted
        badge={paidPlanBadge(data, "basic")}
        billingLabel={billingLabelForInterval(interval)}
        terms={<BasicIntroTerms offer={shownOffer} />}
        introOffer={shownOffer}
        testId="billing-plan-basic"
      />
      <PricingCard
        name="Pro"
        price={formatPlanPrice(proPlan, interval)}
        description="More recording time for busy servers."
        features={[
          "No weekly recording limit",
          "Ask across accessible meeting history",
          meetingLengthFeature("pro"),
          "Priority features + support",
        ]}
        cta={proCta}
        ctaDisabled={proDisabled}
        ctaProps={proDisabled ? { variant: "light" } : { onClick: checkoutPro }}
        badge={paidPlanBadge(data, "pro", "More recording time")}
        tone="default"
        borderColor={uiColors.accentBorder}
        borderWidth={uiBorders.accentWidth}
        billingLabel={billingLabelForInterval(interval)}
        testId="billing-plan-pro"
      />
    </div>
  );
}

function expandedPlanSelection(data: BillingData, showPlans: boolean): boolean {
  return (
    data.tier === "free" ||
    data.billingSource === "manual_comp" ||
    isTerminalStripeHistory(data) ||
    showPlans
  );
}
function paidPlanBadge(
  data: BillingData,
  tier: PaidTier,
  fallback?: string,
): string | undefined {
  return data.tier === tier && !isTerminalStripeHistory(data)
    ? "Current plan"
    : fallback;
}

function BillingPromoCode({
  promoCode,
  onPromoCodeChange,
  hasPromo,
  disabled,
  offer,
  offerChoice,
  onOfferChoiceChange,
}: Pick<
  BillingPlansProps,
  | "promoCode"
  | "onPromoCodeChange"
  | "offer"
  | "offerChoice"
  | "onOfferChoiceChange"
> & { hasPromo: boolean; disabled: boolean }) {
  return (
    <>
      <Stack gap={4}>
        <Group gap="sm" align="flex-end" wrap="wrap">
          <TextInput
            label="Promo code"
            placeholder="Enter code"
            className="ph-no-capture"
            value={promoCode}
            disabled={disabled}
            onChange={(event) => onPromoCodeChange(event.currentTarget.value)}
            style={{ flex: "1 1 220px" }}
          />
          {hasPromo ? (
            <Button
              variant="subtle"
              color="gray"
              size="xs"
              disabled={disabled}
              onClick={() => onPromoCodeChange("")}
            >
              Clear
            </Button>
          ) : null}
        </Group>
        <Text size="xs" c="dimmed">
          One code per purchase. Applied at checkout.
        </Text>
      </Stack>
      {offer.status === "available" && hasPromo && (
        <IntroPromotionChoice
          choice={offerChoice}
          onChange={onOfferChoiceChange}
          disabled={disabled}
        />
      )}
    </>
  );
}

export default function BillingPlansSection({
  data,
  interval,
  onIntervalChange,
  hasAnnualPlans,
  showPlans,
  onExpandPlans,
  onTogglePlans,
  onCheckout,
  promoCode,
  onPromoCodeChange,
  basicPlan,
  proPlan,
  offer,
  offerChoice,
  onOfferChoiceChange,
  busy,
  checkoutBlocked,
  canChange,
}: BillingPlansProps) {
  const isFreePlan = data.tier === "free";
  const plansExpanded = expandedPlanSelection(data, showPlans);
  const hasPromo = promoCode.trim().length > 0;
  const managementOnly =
    requiresStripeManagement(data) || data.billingSource === "forced";
  const shownOffer =
    offerChoice === "promotion" && hasPromo
      ? { status: "inactive" as const }
      : offer;
  const controlsDisabled = busy || checkoutBlocked;
  return (
    <Surface
      p="lg"
      tone="default"
      onClick={!plansExpanded ? onExpandPlans : undefined}
      style={{
        width: "100%",
        containerType: "inline-size",
        ...(plansExpanded
          ? {}
          : {
              cursor: "pointer",
              borderColor: uiColors.highlightBorder,
            }),
      }}
      data-testid="billing-plans"
    >
      <Stack gap="sm">
        <Group justify="space-between" align="center" wrap="wrap">
          <Group gap="sm" align="center">
            <Title order={4}>Plans</Title>
          </Group>
          <SegmentedControl<BillingInterval>
            value={interval}
            onChange={onIntervalChange}
            data={[
              { label: "Monthly", value: "month" },
              {
                label: "Annual",
                value: "year",
                disabled: !hasAnnualPlans,
              },
            ]}
            size="sm"
            data-testid="billing-interval"
            aria-label="Billing period"
            classNames={{
              root: classes.billingPeriod,
              control: classes.control,
              label: classes.label,
            }}
            disabled={controlsDisabled}
          />
          {isFreePlan ? null : (
            <Button
              size="xs"
              variant="subtle"
              color="gray"
              onClick={onTogglePlans}
            >
              {plansExpanded ? "Hide plans" : "Compare plans"}
            </Button>
          )}
        </Group>
        {!managementOnly && (
          <BillingPromoCode
            promoCode={promoCode}
            onPromoCodeChange={onPromoCodeChange}
            hasPromo={hasPromo}
            disabled={controlsDisabled}
            offer={offer}
            offerChoice={offerChoice}
            onOfferChoiceChange={onOfferChoiceChange}
          />
        )}
        <IntroOfferAvailability offer={offer} />
        {!plansExpanded ? (
          <Text size="sm" c="dimmed">
            Compare plan details when you are ready to change tiers.
          </Text>
        ) : null}
        <Collapse expanded={plansExpanded}>
          <Divider my="sm" />
          <BillingPlanCards
            data={data}
            interval={interval}
            basicPlan={basicPlan}
            proPlan={proPlan}
            offer={offer}
            busy={busy}
            checkoutBlocked={checkoutBlocked}
            canChange={canChange}
            onCheckout={onCheckout}
            shownOffer={shownOffer}
          />
        </Collapse>
      </Stack>
    </Surface>
  );
}
