import type Stripe from "stripe";
import {
  BASIC_ANNUAL_INTRO_OFFER_ID,
  BASIC_ANNUAL_INTRO_TERMS,
} from "../types/basicIntroOffers";
import type { FirstYearPayment } from "../types/pricing";
import type { StripeClient } from "../types/stripe";
import { readChangedAnnualPayment } from "./billingChangePaymentHistory";
import { stripeId } from "./billingChangeProvider";
import { config } from "./configService";

function hasUnsupportedFirstInvoice(
  invoice: Stripe.Invoice,
  subscription: Stripe.Subscription,
  referenceId: string,
  expectedLivemode: boolean,
): boolean {
  const invoiceSubscription =
    invoice.parent?.subscription_details?.subscription;
  const owner = stripeId(invoice.customer);
  const subscriptionOwner =
    typeof subscription.customer === "string"
      ? subscription.customer
      : subscription.customer.id;
  return (
    invoice.id !== referenceId ||
    stripeId(invoiceSubscription) !== subscription.id ||
    owner !== subscriptionOwner ||
    invoice.livemode !== subscription.livemode ||
    invoice.livemode !== expectedLivemode ||
    invoice.status !== "paid" ||
    invoice.billing_reason !== "subscription_create"
  );
}

function hasUnsupportedFirstPayment(invoice: Stripe.Invoice): boolean {
  return (
    invoice.currency !== "usd" ||
    invoice.subtotal !== BASIC_ANNUAL_INTRO_TERMS.regularUnitAmount ||
    invoice.total_excluding_tax !==
      BASIC_ANNUAL_INTRO_TERMS.discountedUnitAmount ||
    !Number.isSafeInteger(invoice.amount_paid) ||
    invoice.amount_paid < BASIC_ANNUAL_INTRO_TERMS.discountedUnitAmount ||
    invoice.amount_paid !== invoice.total ||
    invoice.amount_remaining !== 0 ||
    invoice.starting_balance !== 0 ||
    invoice.ending_balance !== 0 ||
    invoice.pre_payment_credit_notes_amount !== 0 ||
    invoice.post_payment_credit_notes_amount !== 0
  );
}

function hasUnsupportedAnnualLine(invoice: Stripe.Invoice): boolean {
  const line = invoice.lines.data[0];
  return (
    invoice.lines.has_more ||
    invoice.lines.data.length !== 1 ||
    !line ||
    line.invoice !== invoice.id ||
    line.currency !== "usd" ||
    line.livemode !== invoice.livemode ||
    line.subtotal !== BASIC_ANNUAL_INTRO_TERMS.regularUnitAmount ||
    line.quantity !== 1
  );
}

function hasUnsupportedAnnualItem(
  line: Stripe.InvoiceLineItem,
  subscription: Stripe.Subscription,
): boolean {
  const item = subscription.items.data[0];
  const lineParent = line.parent?.subscription_item_details;
  const priceId = stripeId(line.pricing?.price_details?.price);
  return (
    lineParent?.subscription !== subscription.id ||
    lineParent.subscription_item !== item.id ||
    lineParent.proration !== false ||
    priceId !== item.price.id
  );
}

function hasUnsupportedAnnualPrice(item: Stripe.SubscriptionItem): boolean {
  return Boolean(
    item.quantity !== 1 ||
    item.price.currency !== "usd" ||
    item.price.unit_amount !== BASIC_ANNUAL_INTRO_TERMS.regularUnitAmount ||
    item.price.type !== "recurring" ||
    item.price.billing_scheme !== "per_unit" ||
    item.price.transform_quantity ||
    item.price.recurring?.interval !== "year" ||
    item.price.recurring.interval_count !== 1 ||
    item.price.recurring.usage_type !== "licensed",
  );
}

function hasUnsupportedAnnualTerm(
  line: Stripe.InvoiceLineItem,
  item: Stripe.SubscriptionItem,
): boolean {
  const termDays = (line.period.end - line.period.start) / 86400;
  return (
    ![365, 366].includes(termDays) ||
    line.period.start !== item.current_period_start ||
    line.period.end !== item.current_period_end
  );
}

function hasUnsupportedAnnualCoupon(
  invoice: Stripe.Invoice,
  subscription: Stripe.Subscription,
  discount: Stripe.Discount | Stripe.DeletedDiscount,
  coupon: Stripe.Coupon | Stripe.DeletedCoupon | null,
): boolean {
  return Boolean(
    invoice.discounts.length !== 1 ||
    !coupon ||
    coupon.deleted ||
    coupon.id !== subscription.metadata.intro_offer_coupon_id ||
    coupon.duration !== "once" ||
    coupon.duration_in_months !== null ||
    coupon.percent_off !== BASIC_ANNUAL_INTRO_TERMS.percentOff ||
    coupon.amount_off !== null ||
    coupon.currency !== null ||
    coupon.livemode !== invoice.livemode ||
    discount.promotion_code,
  );
}

function hasUnsupportedAnnualDiscount(
  amounts:
    | Stripe.InvoiceLineItem["discount_amounts"]
    | Stripe.Invoice["total_discount_amounts"],
  discount: Stripe.Discount | Stripe.DeletedDiscount,
): boolean {
  const amount = amounts?.[0];
  const appliedId =
    typeof amount?.discount === "string"
      ? amount.discount
      : amount?.discount.id;
  return (
    amounts?.length !== 1 ||
    amount?.amount !==
      BASIC_ANNUAL_INTRO_TERMS.regularUnitAmount -
        BASIC_ANNUAL_INTRO_TERMS.discountedUnitAmount ||
    appliedId !== discount.id
  );
}

// Pure evidence predicate: preserve the short-circuit order of the full native
// first-year invoice contract. Retrieval and display classification stay outside.
function hasUnsupportedAnnualPaymentEvidence(
  invoice: Stripe.Invoice,
  subscription: Stripe.Subscription,
  referenceId: string,
  discount: Stripe.Discount | Stripe.DeletedDiscount,
  coupon: Stripe.Coupon | Stripe.DeletedCoupon | null,
  expectedLivemode: boolean,
): boolean {
  const line = invoice.lines.data[0];
  return Boolean(
    hasUnsupportedFirstInvoice(
      invoice,
      subscription,
      referenceId,
      expectedLivemode,
    ) ||
    hasUnsupportedFirstPayment(invoice) ||
    hasUnsupportedAnnualLine(invoice) ||
    hasUnsupportedAnnualItem(line, subscription) ||
    hasUnsupportedAnnualPrice(subscription.items.data[0]) ||
    hasUnsupportedAnnualTerm(line, subscription.items.data[0]) ||
    hasUnsupportedAnnualCoupon(invoice, subscription, discount, coupon) ||
    hasUnsupportedAnnualDiscount(line.discount_amounts, discount) ||
    hasUnsupportedAnnualDiscount(invoice.total_discount_amounts, discount) ||
    line.pretax_credit_amounts?.some((credit) => credit.type !== "discount"),
  );
}

function matchesCurrentInvoiceAssociation(
  invoice: Stripe.Invoice,
  subscription: Stripe.Subscription,
  referenceId: string,
): boolean {
  return (
    invoice.id === referenceId &&
    stripeId(invoice.customer) === stripeId(subscription.customer) &&
    stripeId(invoice.parent?.subscription_details?.subscription) ===
      subscription.id &&
    invoice.livemode === subscription.livemode &&
    invoice.livemode === (config.subscription.stripeMode === "live")
  );
}

function matchesCurrentInvoiceLine(
  invoice: Stripe.Invoice,
  subscription: Stripe.Subscription,
): boolean {
  const line = invoice.lines.data[0];
  const item = subscription.items.data[0];
  if (!line || invoice.lines.has_more || invoice.lines.data.length !== 1)
    return false;
  const parent = line.parent?.subscription_item_details;
  return (
    line.invoice === invoice.id &&
    line.currency === item.price.currency &&
    line.livemode === subscription.livemode &&
    stripeId(line.pricing?.price_details?.price) === item.price.id &&
    parent?.subscription === subscription.id &&
    parent.subscription_item === item.id &&
    parent.proration === false
  );
}

function hasUndiscountedCurrentTerm(
  invoice: Stripe.Invoice,
  subscription: Stripe.Subscription,
): boolean {
  const line = invoice.lines.data[0];
  const item = subscription.items.data[0];
  return (
    item.quantity === 1 &&
    line.quantity === 1 &&
    item.price.unit_amount !== null &&
    line.subtotal === item.price.unit_amount &&
    invoice.subtotal === line.subtotal &&
    !line.discount_amounts?.length &&
    line.period.start === item.current_period_start &&
    line.period.end === item.current_period_end
  );
}

function isVerifiedRegularRenewal(
  invoice: Stripe.Invoice,
  subscription: Stripe.Subscription,
  referenceId: string,
): boolean {
  if (
    invoice.billing_reason !== "subscription_cycle" ||
    invoice.status !== "paid" ||
    invoice.discounts.length ||
    invoice.total_discount_amounts?.length
  )
    return false;
  return (
    matchesCurrentInvoiceAssociation(invoice, subscription, referenceId) &&
    matchesCurrentInvoiceLine(invoice, subscription) &&
    hasUndiscountedCurrentTerm(invoice, subscription)
  );
}

// A consumed once discount remains on its invoice, not on subscription.discounts.
export async function getAnnualIntroFirstYearPayment(
  stripe: StripeClient,
  subscription: Stripe.Subscription,
): Promise<FirstYearPayment | null> {
  try {
    const changed = await readChangedAnnualPayment(stripe, subscription);
    if (changed !== undefined) return changed;
  } catch {
    return { status: "unavailable" };
  }
  if (subscription.metadata.intro_offer_id !== BASIC_ANNUAL_INTRO_OFFER_ID)
    return null;
  try {
    const reference = subscription.latest_invoice;
    if (!reference || subscription.items.data.length !== 1)
      return { status: "unavailable" };
    const invoice = await stripe.invoices.retrieve(
      typeof reference === "string" ? reference : reference.id,
      { expand: ["discounts.source.coupon"] },
    );
    if (
      isVerifiedRegularRenewal(
        invoice,
        subscription,
        typeof reference === "string" ? reference : reference.id,
      )
    )
      return null;
    const discount = invoice.discounts[0];
    if (!discount || typeof discount === "string")
      return { status: "unavailable" };
    const couponReference = discount.source.coupon;
    const coupon =
      typeof couponReference === "string"
        ? await stripe.coupons.retrieve(couponReference)
        : couponReference;
    if (
      hasUnsupportedAnnualPaymentEvidence(
        invoice,
        subscription,
        typeof reference === "string" ? reference : reference.id,
        discount,
        coupon,
        config.subscription.stripeMode === "live",
      )
    )
      return { status: "unavailable" };
    const line = invoice.lines.data[0];
    return {
      status: "available",
      currency: "usd",
      discountedSubtotal: BASIC_ANNUAL_INTRO_TERMS.discountedUnitAmount,
      amountPaid: invoice.amount_paid,
      periodStartsAt: new Date(line.period.start * 1000).toISOString(),
      periodEndsAt: new Date(line.period.end * 1000).toISOString(),
    };
  } catch {
    return { status: "unavailable" };
  }
}
