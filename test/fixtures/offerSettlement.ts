import { getMockStore, resetMockStore } from "../../src/repositories/mockStore";
import { getPurchaseRepository } from "../../src/repositories/purchaseAttemptRepository";
import type { IntroOfferId } from "../../src/types/offerUsage";
import type { PurchaseAttempt } from "../../src/types/purchase";
import type {
  StripeClient,
  StripeSubscription,
  StripeInvoice,
  StripeMetadata,
  StripePrice,
} from "../../src/types/stripe";

const guildId = "111111111111111111";
const createdAt = Date.parse("2026-10-14T12:00:00Z");
async function fixture(annual = false) {
  resetMockStore();
  const offerId: IntroOfferId = annual
    ? "basic_annual_intro_v1"
    : "basic_intro_v1";
  const unitAmount = annual ? 10000 : 1000;
  const paid = annual ? 6000 : 600;
  const operation: PurchaseAttempt = {
    guildId,
    attemptId: "op",
    revision: "op-r1",
    payerId: "payer",
    customerId: "cus",
    mode: "test",
    fingerprint: "terms",
    createdAt,
    state: "open",
    sessionId: "cs",
    checkout: {
      metadata: { intro_offer_id: offerId, intro_offer_coupon_id: "coupon" },
      line_items: [{ price: "price", quantity: 1 }],
      discounts: [{ coupon: "coupon" }],
    },
  };
  const reserved = {
    guildId,
    mode: "test",
    offerId,
    revision: "offer-r1",
    state: "reserved",
    operationId: "op",
    reservedAt: createdAt,
    terms: {
      priceId: "price",
      couponId: "coupon",
      currency: "usd",
      interval: annual ? "year" : "month",
      regularUnitAmount: unitAmount,
      discountedUnitAmount: paid,
      durationMonths: annual ? 12 : 3,
    },
  };
  getMockStore().subscriptions.set(guildId, {
    guildId,
    status: "active",
    tier: "basic",
    subscriptionType: "stripe",
    startDate: "now",
    stripeCustomerId: "cus",
    stripeSubscriptionId: "sub",
    stripeSyncRevision: "sub-r1",
  });
  await getPurchaseRepository().compareAndWrite(
    operation,
    undefined,
    getMockStore().subscriptions.get(guildId),
    undefined,
    { next: reserved, expected: undefined },
  );
  const discount = { id: "di", source: { type: "coupon", coupon: "coupon" } };
  const transitions: Pick<
    StripeInvoice["status_transitions"],
    "paid_at" | "voided_at"
  > = { paid_at: createdAt / 1000 + 1, voided_at: null };
  const invoice = {
    id: "in",
    customer: "cus",
    status: "paid",
    livemode: false,
    currency: "usd",
    billing_reason: "subscription_create",
    parent: { subscription_details: { subscription: "sub" } },
    amount_paid: paid,
    amount_remaining: 0,
    subtotal: unitAmount,
    total_excluding_tax: paid,
    status_transitions: transitions,
    discounts: [discount],
    total_discount_amounts: [{ amount: unitAmount - paid, discount: "di" }],
    lines: {
      has_more: false,
      data: [
        {
          id: "il",
          invoice: "in",
          currency: "usd",
          livemode: false,
          quantity: 1,
          amount: unitAmount,
          subtotal: unitAmount,
          pricing: { price_details: { price: "price" } },
          parent: {
            subscription_item_details: {
              subscription: "sub",
              subscription_item: "si",
              proration: false,
            },
          },
          period: {
            start: createdAt / 1000,
            end: createdAt / 1000 + (annual ? 365 : 31) * 86400,
          },
          discount_amounts: [{ amount: unitAmount - paid, discount: "di" }],
        },
      ],
    },
  };
  const metadata: StripeMetadata = {
    guild_id: guildId,
    discord_id: "payer",
    purchase_attempt_id: "op",
    intro_offer_id: offerId,
    intro_offer_coupon_id: "coupon",
  };
  const subscription = {
    id: "sub",
    status: "active",
    customer: "cus",
    livemode: false,
    metadata,
    latest_invoice: "in",
    discounts: [],
    items: {
      data: [
        {
          id: "si",
          quantity: 1,
          price: {
            id: "price",
            currency: "usd",
            unit_amount: unitAmount,
            recurring: {
              interval: annual ? "year" : "month",
              interval_count: 1,
            },
          },
          current_period_start: createdAt / 1000,
          current_period_end: invoice.lines.data[0].period.end,
        },
      ],
    },
  };
  const stripe = {
    invoices: {
      retrieve: jest.fn<Promise<typeof invoice>, [id: string]>(
        async () => invoice,
      ),
    },
    checkout: {
      sessions: {
        retrieve: jest.fn(async () => ({
          id: "cs",
          status: "complete",
          customer: "cus",
          livemode: false,
          subscription: "sub",
          invoice: "in",
          metadata: { guild_id: guildId, purchase_attempt_id: "op" },
        })),
      },
    },
  };
  return {
    offerId,
    invoice,
    subscription,
    stripe,
    native: subscription as unknown as StripeSubscription,
    client: stripe as unknown as StripeClient,
    reserved,
  };
}

async function retiredPurchaseFixture(annual = false) {
  const f = await fixture(annual);
  f.subscription.status = "canceled";
  const store = getMockStore();
  const old = store.purchaseAttempts.get(guildId)!;
  store.purchaseAttempts.set(guildId, {
    ...old,
    state: "completed",
    subscriptionId: "sub",
  });
  const pointer = { ...store.subscriptions.get(guildId)!, status: "canceled" };
  store.subscriptions.set(guildId, pointer);
  const create = jest.fn(async () => {
    const current = store.purchaseAttempts.get(guildId)!;
    return {
      id: "cs-new",
      status: "open",
      url: "https://checkout.stripe.com/new",
      customer: "cus-new",
      livemode: false,
      metadata: { guild_id: guildId, purchase_attempt_id: current.attemptId },
    };
  });
  Object.assign(f.stripe, {
    subscriptions: { retrieve: jest.fn(async () => f.subscription) },
    customers: { create: jest.fn(async () => ({ id: "cus-new" })) },
  });
  Object.assign(f.stripe.checkout.sessions, { create });
  const { createInitialPurchase } =
    await import("../../src/services/initialPurchaseService");
  const purchase = () =>
    createInitialPurchase({
      stripe: f.client,
      user: { id: "payer-new" },
      guildId,
      mode: "test",
      expected: pointer,
      checkout: {
        line_items: [{ price: "price-regular", quantity: 1 }],
        metadata: { guild_id: guildId, discord_id: "payer-new" },
      },
    });
  return { ...f, old, create, purchase };
}

async function historicalFixture(annual = false) {
  const f = await fixture(annual);
  const metadata = { ...f.subscription.metadata };
  const coupon = {
    id: "coupon",
    livemode: false,
    percent_off: 40,
    amount_off: null,
    currency: null,
    duration: annual ? "once" : "repeating",
    duration_in_months: annual ? null : 3,
    valid: false,
    applies_to: { products: ["prod-historical-basic"] },
  };
  const invoice = {
    ...f.invoice,
    created: createdAt / 1000,
    discounts: [
      { ...f.invoice.discounts[0], source: { type: "coupon", coupon } },
    ],
    parent: { subscription_details: { subscription: "sub", metadata } },
  };
  const scope = {
    guildId,
    mode: "test" as const,
    createdBefore: createdAt / 1000 + 10,
    accountId: "acct-owned",
  };
  return {
    ...f,
    invoice,
    metadata,
    coupon,
    scope,
    nativeInvoice: invoice as unknown as StripeInvoice,
    nativePrice: {
      ...f.subscription.items.data[0].price,
      product: "prod-historical-basic",
      livemode: false,
      type: "recurring",
      billing_scheme: "per_unit",
      transform_quantity: null,
      recurring: {
        ...f.subscription.items.data[0].price.recurring,
        usage_type: "licensed",
      },
    } as unknown as StripePrice,
  };
}

export {
  guildId as settlementGuildId,
  createdAt as settlementCreatedAt,
  fixture as offerSettlementFixture,
  retiredPurchaseFixture,
  historicalFixture as historicalSettlementFixture,
};
