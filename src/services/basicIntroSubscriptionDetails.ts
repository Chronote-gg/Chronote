import type Stripe from "stripe";
import type { ProviderSubscriptionDetails } from "../types/pricing";
import type { StripeClient } from "../types/stripe";
import { resolveSubscriptionCancellationAt } from "../utils/stripeCancellation";
import { getAnnualIntroFirstYearPayment } from "./basicIntroAnnualPayment";
import { stripeId } from "./billingChangeProvider";
import { config } from "./configService";
import { readSubscriptionPaymentProgress } from "./subscriptionPaymentProgress";

export function activeBasicIntroDiscount(
  subscription: Stripe.Subscription,
): Stripe.Discount | null {
  const couponIds = [
    subscription.metadata.intro_offer_coupon_id,
    subscription.metadata.chronote_change_coupon_id,
    config.stripe.basicIntroOffer.couponId,
    config.stripe.basicIntroOffer.annualCouponId,
  ].filter(Boolean);
  const discounts = [
    ...(subscription.discounts ?? []),
    ...subscription.items.data.flatMap((item) => item.discounts ?? []),
  ];
  for (const discount of discounts) {
    if (typeof discount === "string")
      throw new Error("Stripe did not expand subscription discounts");
    const coupon = discount.source.coupon;
    const actualCouponId = typeof coupon === "string" ? coupon : coupon?.id;
    if (
      actualCouponId &&
      couponIds.includes(actualCouponId) &&
      !discount.promotion_code &&
      (discount.end === null || discount.end > Date.now() / 1000)
    )
      return discount;
  }
  return null;
}

async function scopedSubscriptionCoupon(
  stripe: StripeClient,
  discount: Stripe.Discount,
  price: Stripe.Price,
): Promise<Stripe.Coupon | null> {
  const source = discount.source.coupon;
  let coupon = typeof source === "string" ? null : source;
  const couponId = stripeId(source);
  if (coupon?.deleted) return null;
  if (!coupon || !coupon.applies_to) {
    if (!couponId) return null;
    try {
      // applies_to is expandable, and omission on the subscription expansion
      // cannot prove that the coupon is unrestricted.
      coupon = await stripe.coupons.retrieve(couponId, {
        expand: ["applies_to"],
      });
    } catch {
      return null;
    }
  }
  if (!coupon || coupon.id !== couponId) return null;
  const productId = stripeId(price.product);
  if (coupon.applies_to && !productId) return null;
  return coupon;
}

function availableSubscriptionDiscounts(
  subscription: Stripe.Subscription,
  item: Stripe.SubscriptionItem,
): (Stripe.Discount | string)[] | null {
  const discounts = [
    ...(subscription.discounts ?? []),
    ...(item.discounts ?? []),
  ].filter(
    (value) =>
      typeof value === "string" ||
      value.end === null ||
      value.end > Date.now() / 1000,
  );
  if (
    discounts.length > 1 ||
    discounts.some((value) => typeof value === "string")
  )
    return null;
  return discounts;
}

function couponAppliesToProduct(
  coupon: Stripe.Coupon,
  productId: string | undefined,
): boolean {
  return (
    !coupon.applies_to ||
    Boolean(productId && coupon.applies_to.products.includes(productId))
  );
}

async function subscriptionDiscountDetails(
  stripe: StripeClient,
  subscription: Stripe.Subscription,
  item: Stripe.SubscriptionItem,
  unitAmount: number,
): Promise<
  | { status: "unavailable" }
  | {
      status: "available";
      intro: Stripe.Discount | null;
      discountDetails: Extract<
        ProviderSubscriptionDetails,
        { status: "available" }
      >["discount"];
      discountedUnitAmount: number | null;
    }
> {
  const price = item.price;
  const intro = activeBasicIntroDiscount(subscription);
  const discounts = availableSubscriptionDiscounts(subscription, item);
  if (!discounts) return { status: "unavailable" };
  const discount = discounts[0];
  const undiscounted = {
    status: "available" as const,
    intro,
    discountDetails: null,
    discountedUnitAmount: null,
  };
  if (!discount || typeof discount === "string") return undiscounted;

  const coupon = await scopedSubscriptionCoupon(stripe, discount, price);
  if (!coupon) return { status: "unavailable" };
  if (!couponAppliesToProduct(coupon, stripeId(price.product)))
    return undiscounted;
  if (coupon.amount_off !== null && coupon.currency !== price.currency)
    return { status: "unavailable" };

  return {
    status: "available",
    intro,
    discountDetails: {
      percentOff: coupon.percent_off,
      amountOff: coupon.amount_off,
      durationMonths: coupon.duration_in_months,
      endsAt:
        discount.end === null
          ? null
          : new Date(discount.end * 1000).toISOString(),
      introductory: discount.id === intro?.id,
    },
    discountedUnitAmount: Math.max(
      0,
      Math.round(
        unitAmount * (1 - (coupon.percent_off ?? 0) / 100) -
          (coupon.amount_off ?? 0),
      ),
    ),
  };
}

export async function getProviderSubscriptionDetails(
  stripe: StripeClient,
  subscription: Stripe.Subscription,
): Promise<ProviderSubscriptionDetails> {
  const item = subscription.items.data[0];
  if (
    subscription.items.data.length !== 1 ||
    item.quantity !== 1 ||
    item.price.recurring?.interval_count !== 1
  )
    return { status: "unavailable" };
  const interval = item.price.recurring.interval;
  const price = item.price;
  if (interval !== "month" && interval !== "year")
    return { status: "unavailable" };
  const cancellationAt = resolveSubscriptionCancellationAt(subscription);
  if (![null, item.current_period_end].includes(cancellationAt))
    return { status: "unavailable" };
  const unitAmount = price.unit_amount;
  if (unitAmount === null) return { status: "unavailable" };
  const result = await subscriptionDiscountDetails(
    stripe,
    subscription,
    item,
    unitAmount,
  );
  if (result.status === "unavailable") return { status: "unavailable" };
  const { discountDetails, discountedUnitAmount } = result;
  return {
    status: "available",
    priceId: price.id,
    currency: price.currency,
    unitAmount,
    discountedUnitAmount,
    interval: interval === "month" ? "month" : "year",
    renewalAt: ["canceled", "incomplete_expired"].includes(subscription.status)
      ? null
      : new Date(item.current_period_end * 1000).toISOString(),
    cancelAtPeriodEnd: cancellationAt !== null,
    discount: discountDetails,
    firstYearPayment: await getAnnualIntroFirstYearPayment(
      stripe,
      subscription,
    ),
    paymentProgress: await readSubscriptionPaymentProgress(
      stripe,
      subscription,
    ),
    planChangesRestricted: false,
    planChangeRestrictionEndsAt: null,
  };
}

export const SUBSCRIPTION_DISCOUNT_EXPANSIONS = [
  "discounts.source.coupon",
  "items.data.discounts",
];
