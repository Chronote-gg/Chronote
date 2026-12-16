import type { GuildSubscription } from "../../src/types/db";
import type { OfferUsage } from "../../src/types/offerUsage";
import type { PurchaseAttempt } from "../../src/types/purchase";

export function offerPurchaseOperation(
  guildId: string,
  fields: Pick<PurchaseAttempt, "attemptId" | "payerId" | "state">,
): PurchaseAttempt {
  return {
    guildId,
    revision: "op-r1",
    mode: "test",
    fingerprint: "terms",
    createdAt: 100,
    checkout: {},
    ...fields,
  };
}

export function offerSubscriptionPointer(
  guildId: string,
  fields: {
    stripeSubscriptionId: string;
    stripeSyncRevision?: string;
    tier?: string;
    status?: string;
    startDate?: string;
  },
): GuildSubscription {
  return {
    guildId,
    tier: "basic",
    status: "active",
    subscriptionType: "stripe",
    startDate: "now",
    ...fields,
  };
}

export function historicalPaidOffer(
  guildId: string,
  {
    revision,
    customerId,
    subscriptionId,
  }: {
    revision: string;
    customerId: string;
    subscriptionId: string;
  },
): Extract<OfferUsage, { state: "used" }> {
  const priceId = "price";
  const settledAt = 200;
  return {
    guildId,
    mode: "test",
    offerId: "basic_intro_v1",
    revision,
    state: "used",
    operationId: "original",
    reservedAt: 100,
    usedAt: settledAt,
    terms: {
      priceId,
      couponId: "coupon",
      currency: "usd",
      interval: "month",
      regularUnitAmount: 1000,
      discountedUnitAmount: 600,
      durationMonths: 3,
    },
    settlement: {
      customerId,
      subscriptionId,
      subscriptionItemId: "item",
      invoiceId: "invoice",
      priceId,
      status: "paid",
      amountPaid: 0,
      amountRemaining: 0,
      settledAt,
    },
  };
}
