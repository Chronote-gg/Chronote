import { providerModeSchema } from "../types/offerUsage";
import { readIntroOfferDecision } from "./introOfferEligibility";
import { readLedgerWriterRuntime } from "./ledgerWriterRuntime";
import type { IntroOfferAuthority } from "../types/introOfferAuthority";
import {
  BASIC_ANNUAL_INTRO_OFFER_ID,
  BASIC_INTRO_TERMS,
  BASIC_ANNUAL_INTRO_TERMS,
} from "../types/basicIntroOffers";
export {
  BASIC_INTRO_OFFER_ID,
  BASIC_ANNUAL_INTRO_OFFER_ID,
} from "../types/basicIntroOffers";
import type Stripe from "stripe";
import type { GuildSubscription } from "../types/db";
import type { PurchaseAttempt } from "../types/purchase";
import { getPurchaseRepository } from "../repositories/purchaseAttemptRepository";
import { getPaidPlans } from "./pricingService";
import { BillingActionError } from "./billingActionError";
import {
  attemptIntroOffer,
  frozenIntroOffer,
  introOfferIdFor,
  openAttemptHoldingOffer,
  ownsFrozenReservation,
} from "./purchaseAttemptOffer";

import { z } from "zod";
import type {
  BasicIntroOffer,
  BillingInterval,
  ExpectedIntroOffer,
  IntroOfferChoice,
  PaidPlan,
} from "../types/pricing";
import type { StripeClient } from "../types/stripe";
import { config } from "./configService";

export { getAnnualIntroFirstYearPayment } from "./basicIntroAnnualPayment";
export {
  activeBasicIntroDiscount,
  getProviderSubscriptionDetails,
  SUBSCRIPTION_DISCOUNT_EXPANSIONS,
} from "./basicIntroSubscriptionDetails";

const CHECKOUT_LIFETIME_SECONDS = 3600;
export async function verifyBasicIntroPortalConfiguration(
  stripe: StripeClient,
  configurationId: string,
): Promise<string> {
  if (!configurationId)
    throw new Error("Introductory billing management is not configured");
  const portal =
    await stripe.billingPortal.configurations.retrieve(configurationId);
  if (
    !portal.active ||
    portal.id !== configurationId ||
    portal.livemode !== (config.subscription.stripeMode === "live") ||
    portal.features.subscription_update.enabled ||
    !portal.features.payment_method_update.enabled ||
    !portal.features.subscription_cancel.enabled
  ) {
    throw new Error("Introductory billing management configuration is unsafe");
  }
  return portal.id;
}

function unsupportedIntroPrice(
  price: Stripe.Price,
  plan: PaidPlan,
  interval: BillingInterval,
  terms: typeof BASIC_INTRO_TERMS | typeof BASIC_ANNUAL_INTRO_TERMS,
  live: boolean,
): boolean {
  return Boolean(
    price.lookup_key !==
      (interval === "year"
        ? config.stripe.lookupKeys.basicAnnual
        : config.stripe.lookupKeys.basicMonthly) ||
    price.transform_quantity ||
    !price.active ||
    price.id !== plan.priceId ||
    price.livemode !== live ||
    price.currency !== terms.currency ||
    price.unit_amount !== terms.regularUnitAmount ||
    price.billing_scheme !== "per_unit" ||
    price.type !== "recurring" ||
    price.recurring?.interval !== interval ||
    price.recurring.interval_count !== 1 ||
    price.recurring.usage_type !== "licensed",
  );
}

function couponRedemptionEndsTooSoon(
  redeemBy: number | null,
  enrollmentEnd: number | null,
): boolean {
  return (
    redeemBy !== null &&
    (enrollmentEnd === null ||
      !Number.isFinite(redeemBy) ||
      redeemBy < Math.ceil(enrollmentEnd / 1000) + CHECKOUT_LIFETIME_SECONDS)
  );
}

function unsupportedIntroCoupon(
  coupon: Stripe.Coupon | Stripe.DeletedCoupon,
  couponId: string,
  live: boolean,
  interval: BillingInterval,
  productId: string,
  end: number | null,
  percentOff: number,
): boolean {
  return Boolean(
    coupon.deleted ||
    coupon.id !== couponId ||
    !coupon.valid ||
    coupon.livemode !== live ||
    coupon.percent_off !== percentOff ||
    coupon.amount_off !== null ||
    coupon.currency !== null ||
    coupon.duration !== (interval === "year" ? "once" : "repeating") ||
    coupon.duration_in_months !==
      (interval === "year" ? null : BASIC_INTRO_TERMS.durationMonths) ||
    couponRedemptionEndsTooSoon(coupon.redeem_by, end) ||
    (coupon.applies_to && !coupon.applies_to.products.includes(productId)),
  );
}

function introEnrollmentWindow(
  settings: typeof config.stripe.basicIntroOffer,
  couponId: string,
):
  | { status: "unavailable" }
  | {
      status: "valid";
      start: number;
      end: number | null;
      enrollmentEndsAt: string | null;
    } {
  if (
    [couponId, settings.startsAt, settings.portalConfigurationId].some(
      (value) => !value.trim(),
    )
  )
    return { status: "unavailable" };
  const enrollmentEndsAt = settings.enrollmentEndsAt.trim() || null;
  if (
    !z.iso.datetime({ offset: true }).safeParse(settings.startsAt).success ||
    (enrollmentEndsAt !== null &&
      !z.iso.datetime({ offset: true }).safeParse(enrollmentEndsAt).success)
  )
    return { status: "unavailable" };
  const start = Date.parse(settings.startsAt);
  const end = enrollmentEndsAt === null ? null : Date.parse(enrollmentEndsAt);
  if (
    !Number.isFinite(start) ||
    (end !== null && (!Number.isFinite(end) || start >= end))
  )
    return { status: "unavailable" };
  return { status: "valid", start, end, enrollmentEndsAt };
}

function introCampaign(params: { interval?: BillingInterval; now?: number }):
  | { status: "inactive" | "unavailable" | "expired" }
  | {
      status: "configured";
      settings: typeof config.stripe.basicIntroOffer;
      interval: BillingInterval;
      terms: typeof BASIC_INTRO_TERMS | typeof BASIC_ANNUAL_INTRO_TERMS;
      couponId: string;
      enrollmentEndsAt: string | null;
      end: number | null;
    } {
  const settings = { ...config.stripe.basicIntroOffer };
  const interval = params.interval ?? "month";
  const terms =
    interval === "year" ? BASIC_ANNUAL_INTRO_TERMS : BASIC_INTRO_TERMS;
  const couponId =
    interval === "year" ? settings.annualCouponId : settings.couponId;
  if (!couponId && (interval === "year" || settings.annualCouponId))
    return { status: "inactive" };
  const values = Object.values(settings);
  if (values.every((value) => !value)) return { status: "inactive" };
  const window = introEnrollmentWindow(settings, couponId);
  if (window.status === "unavailable") return window;
  const { start, end, enrollmentEndsAt } = window;
  const now = params.now ?? Date.now();
  if (now < start) return { status: "inactive" };
  if (end !== null && now >= end) return { status: "expired" };
  return {
    status: "configured" as const,
    settings,
    interval,
    terms,
    couponId,
    enrollmentEndsAt,
    end,
  };
}

export async function getBasicIntroOffer(params: {
  stripe: StripeClient;
  plans: PaidPlan[];
  now?: number;
  interval?: BillingInterval;
}): Promise<BasicIntroOffer> {
  if (!config.stripe.introOfferLedgerEnabled) return { status: "inactive" };
  const campaign = introCampaign(params);
  if (campaign.status !== "configured") return campaign;
  const { settings, interval, terms, couponId, enrollmentEndsAt, end } =
    campaign;
  const plan = params.plans.find(
    (candidate) =>
      candidate.tier === "basic" && candidate.interval === interval,
  );
  if (
    !plan ||
    plan.currency !== terms.currency ||
    plan.unitAmount !== terms.regularUnitAmount
  )
    return { status: "unavailable" };
  try {
    const [price, coupon] = await Promise.all([
      params.stripe.prices.retrieve(plan.priceId),
      params.stripe.coupons.retrieve(couponId, {
        expand: ["applies_to"],
      }),
      verifyBasicIntroPortalConfiguration(
        params.stripe,
        settings.portalConfigurationId,
      ),
    ]);
    const live = config.subscription.stripeMode === "live";
    if (unsupportedIntroPrice(price, plan, interval, terms, live))
      return { status: "unavailable" };
    const productId =
      typeof price.product === "string" ? price.product : price.product.id;
    if (
      unsupportedIntroCoupon(
        coupon,
        couponId,
        live,
        interval,
        productId,
        end,
        terms.percentOff,
      )
    )
      return { status: "unavailable" };
    if (end !== null && (params.now ?? Date.now()) >= end)
      return { status: "expired" };
    return {
      status: "available",
      ...terms,
      priceId: price.id,
      enrollmentEndsAt,
    };
  } catch {
    return { status: "unavailable" };
  }
}

const changedTerms = () =>
  new BillingActionError(
    "BAD_REQUEST",
    "Offer terms changed. Review the current price before continuing.",
    "offer_changed_terms",
  );
const unavailableOffer = () =>
  new BillingActionError(
    "BAD_REQUEST",
    "The Basic introductory offer is unavailable. Retry shortly before purchasing.",
    "offer_unavailable",
  );
const choiceRequired = () =>
  new BillingActionError(
    "BAD_REQUEST",
    "Choose the introductory offer or your promotion code before continuing.",
    "discount_choice_required",
  );

export async function selectedOfferDecision(
  stripe: StripeClient,
  guildId: string,
  interval: BillingInterval,
  releasableOperationId?: string,
) {
  const offerId = introOfferIdFor(interval);
  const [account, balance, runtime] = await Promise.all([
    stripe.accounts.retrieve(null),
    stripe.balance.retrieve(),
    readLedgerWriterRuntime(process.env.ECS_CONTAINER_METADATA_URI_V4),
  ]);
  const mode = providerModeSchema.parse(config.subscription.stripeMode);
  if (balance.livemode !== (mode === "live")) throw unavailableOffer();
  return readIntroOfferDecision({
    guildId,
    offerId,
    accountId: account.id,
    mode,
    writerImageDigest: runtime?.imageDigest,
    releasableOperationId,
  });
}
function introIntervalIsUnconfigured(
  interval: BillingInterval | undefined,
): boolean {
  return Boolean(
    Object.values(config.stripe.basicIntroOffer).every((value) => !value) ||
    (interval === "year" && !config.stripe.basicIntroOffer.annualCouponId) ||
    ((interval ?? "month") === "month" &&
      !config.stripe.basicIntroOffer.couponId &&
      config.stripe.basicIntroOffer.annualCouponId),
  );
}

export async function getGuildBasicIntroOffer(params: {
  stripe: StripeClient;
  guildId: string;
  payerId?: string;
  plans?: PaidPlan[];
  interval?: BillingInterval;
}): Promise<BasicIntroOffer> {
  const current = await getPurchaseRepository().get(params.guildId);
  const held = current && (await attemptIntroOffer(current, params));
  if (held) return held;
  if (config.subscription.forceTier) return { status: "ineligible" };
  if (
    !config.stripe.introOfferLedgerEnabled ||
    introIntervalIsUnconfigured(params.interval)
  )
    return { status: "inactive" };
  try {
    const interval = params.interval ?? "month";
    const decision = await selectedOfferDecision(
      params.stripe,
      params.guildId,
      interval,
      await openAttemptHoldingOffer(current, introOfferIdFor(interval)),
    );
    if (decision.state === "used") return { status: "ineligible" };
    if (decision.state !== "unused") return { status: "unavailable" };
    return await getBasicIntroOffer({
      stripe: params.stripe,
      interval: params.interval,
      plans: params.plans ?? (await getPaidPlans(params.stripe)),
    });
  } catch {
    return { status: "unavailable" };
  }
}

async function selectedPriceInterval(
  stripe: StripeClient,
  priceId: string | undefined,
): Promise<BillingInterval | null> {
  if (!priceId) throw unavailableOffer();
  try {
    const price = await stripe.prices.retrieve(priceId);
    const lookup = config.stripe.lookupKeys;
    const matches = [
      { key: lookup.basicMonthly, interval: "month", basic: true },
      { key: lookup.basicAnnual, interval: "year", basic: true },
      { key: lookup.proMonthly, interval: "month", basic: false },
      { key: lookup.proAnnual, interval: "year", basic: false },
    ].filter((candidate) => candidate.key === price.lookup_key);
    const match = matches[0];
    if (
      matches.length !== 1 ||
      !match ||
      price.id !== priceId ||
      !price.active ||
      price.livemode !== (config.subscription.stripeMode === "live") ||
      price.type !== "recurring" ||
      price.recurring?.interval_count !== 1 ||
      price.recurring.interval !== match.interval
    )
      throw unavailableOffer();
    return match.basic ? (match.interval === "year" ? "year" : "month") : null;
  } catch {
    throw unavailableOffer();
  }
}

function reuseIntroCheckout(
  current: PurchaseAttempt,
  checkout: Stripe.Checkout.SessionCreateParams,
  choice: IntroOfferChoice,
  expectedOffer: ExpectedIntroOffer | undefined,
  manualPromotion: boolean,
): Stripe.Checkout.SessionCreateParams {
  const frozen = frozenIntroOffer(current);
  if ((current.offerChoice ?? "automatic") !== choice) throw choiceRequired();
  if (
    expectedOffer &&
    expectedOffer !== (frozen?.status === "available" ? frozen.id : "none")
  )
    throw changedTerms();
  if (frozen) {
    if (manualPromotion) throw choiceRequired();
    return {
      ...checkout,
      discounts: current.checkout.discounts,
      allow_promotion_codes: current.checkout.allow_promotion_codes,
    };
  }
  return checkout;
}

function applyIntroCheckout(
  checkout: Stripe.Checkout.SessionCreateParams,
  offer: BasicIntroOffer,
  choice: IntroOfferChoice,
  applies: boolean,
): Stripe.Checkout.SessionCreateParams {
  const couponId =
    offer.status === "available" && offer.id === BASIC_ANNUAL_INTRO_OFFER_ID
      ? config.stripe.basicIntroOffer.annualCouponId
      : config.stripe.basicIntroOffer.couponId;
  if (
    applies &&
    (checkout.line_items?.length !== 1 ||
      checkout.line_items[0].quantity !== 1 ||
      checkout.discounts?.length)
  )
    throw choiceRequired();
  const offerMetadata = {
    purchase_offer_choice: choice,
    ...(applies && offer.status === "available"
      ? {
          intro_offer_id: offer.id,
          intro_offer_coupon_id: couponId,
          intro_offer_portal_configuration_id:
            config.stripe.basicIntroOffer.portalConfigurationId,
          ...(offer.enrollmentEndsAt
            ? { intro_offer_enrollment_ends_at: offer.enrollmentEndsAt }
            : {}),
        }
      : {}),
  };
  return {
    ...checkout,
    ...(applies
      ? {
          discounts: [{ coupon: couponId }],
          allow_promotion_codes: undefined,
        }
      : {}),
    metadata: { ...checkout.metadata, ...offerMetadata },
    subscription_data: {
      ...checkout.subscription_data,
      metadata: {
        ...checkout.subscription_data?.metadata,
        ...offerMetadata,
      },
    },
  };
}

function acceptIntroQuote(
  choice: IntroOfferChoice,
  eligible: boolean,
  offer: BasicIntroOffer,
  selectedPrice: string | undefined,
  manualPromotion: boolean,
  expectedOffer: ExpectedIntroOffer | undefined,
): boolean {
  const applies =
    choice === "automatic" &&
    eligible &&
    offer.status === "available" &&
    selectedPrice === offer.priceId;
  if (applies && manualPromotion) throw choiceRequired();
  if (
    expectedOffer &&
    expectedOffer !==
      (applies && offer.status === "available" ? offer.id : "none")
  )
    throw changedTerms();
  return applies;
}

function hasManualPromotion(
  checkout: Stripe.Checkout.SessionCreateParams,
): boolean {
  return Boolean(
    checkout.discounts?.some((discount) => discount.promotion_code) ||
    checkout.metadata?.promo_code,
  );
}

function introSettingsSnapshot(): string {
  return JSON.stringify({
    settings: config.stripe.basicIntroOffer,
    enabled: config.stripe.introOfferLedgerEnabled,
    mode: config.subscription.stripeMode,
    forceTier: config.subscription.forceTier,
  });
}

export async function prepareBasicIntroCheckoutWithAuthority(params: {
  stripe: StripeClient;
  guildId: string;
  expected: GuildSubscription | undefined;
  checkout: Stripe.Checkout.SessionCreateParams;
  expectedOffer?: ExpectedIntroOffer;
  offerChoice?: IntroOfferChoice;
  current?: PurchaseAttempt;
  /** Quote as if this attempt's reservation were released (a supersede dry run). */
  releasing?: string;
}): Promise<{
  checkout: Stripe.Checkout.SessionCreateParams;
  authority?: IntroOfferAuthority;
}> {
  const choice = params.offerChoice ?? "automatic";
  const manualPromotion = hasManualPromotion(params.checkout);
  const current = params.current;
  if (current) {
    const frozen = frozenIntroOffer(current);
    if (
      frozen?.status === "available" &&
      !(await ownsFrozenReservation(current, frozen))
    )
      throw unavailableOffer();
    return {
      checkout: reuseIntroCheckout(
        current,
        params.checkout,
        choice,
        params.expectedOffer,
        manualPromotion,
      ),
    };
  }
  if (choice === "promotion" && !manualPromotion)
    throw new BillingActionError(
      "BAD_REQUEST",
      "Enter a promotion code before choosing a promotion.",
      "discount_choice_required",
    );
  const settingsBeforeVerification = introSettingsSnapshot();
  const selectedPrice = params.checkout.line_items?.[0]?.price;
  const quoted = await freshIntroQuote(params, choice, selectedPrice);
  const { eligible, authority } = quoted;
  let { offer } = quoted;
  if (
    offer.status === "available" &&
    offer.enrollmentEndsAt !== null &&
    Date.now() >= Date.parse(offer.enrollmentEndsAt)
  )
    offer = { status: "expired" };
  if (introSettingsSnapshot() !== settingsBeforeVerification)
    throw unavailableOffer();
  const applies = acceptIntroQuote(
    choice,
    eligible,
    offer,
    selectedPrice,
    manualPromotion,
    params.expectedOffer,
  );
  return {
    checkout: applyIntroCheckout(params.checkout, offer, choice, applies),
    ...(applies ? { authority } : {}),
  };
}

function automaticIntroEnabled(choice: IntroOfferChoice): boolean {
  return (
    choice === "automatic" &&
    config.stripe.introOfferLedgerEnabled &&
    !config.subscription.forceTier &&
    Object.values(config.stripe.basicIntroOffer).some(Boolean)
  );
}

async function freshIntroQuote(
  params: Parameters<typeof prepareBasicIntroCheckoutWithAuthority>[0],
  choice: IntroOfferChoice,
  selectedPrice: string | undefined,
) {
  const inactive = {
    eligible: false,
    authority: undefined,
    offer: { status: "inactive" as const },
  };
  if (!automaticIntroEnabled(choice)) return inactive;
  const interval = await selectedPriceInterval(params.stripe, selectedPrice);
  if (!interval || introIntervalIsUnconfigured(interval)) return inactive;

  let decision;
  try {
    decision = await selectedOfferDecision(
      params.stripe,
      params.guildId,
      interval,
      params.releasing,
    );
  } catch {
    throw unavailableOffer();
  }
  if (decision.state === "reserved" || decision.state === "unresolved")
    throw unavailableOffer();
  if (decision.state !== "unused") return inactive;

  const authority = decision.authority;
  let offer: BasicIntroOffer;
  try {
    offer = await getBasicIntroOffer({
      stripe: params.stripe,
      plans: await getPaidPlans(params.stripe),
      interval,
    });
  } catch {
    throw unavailableOffer();
  }
  if (offer.status === "unavailable") throw unavailableOffer();
  if (offer.status === "available" && offer.priceId !== selectedPrice)
    throw changedTerms();
  return { eligible: true, authority, offer };
}

export async function prepareBasicIntroCheckout(
  params: Parameters<typeof prepareBasicIntroCheckoutWithAuthority>[0],
) {
  return (await prepareBasicIntroCheckoutWithAuthority(params)).checkout;
}
