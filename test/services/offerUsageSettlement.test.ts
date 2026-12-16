/** @jest-environment node */
jest.mock("../../src/services/runtimeApiOperationService", () => ({
  runRuntimeApiOperation: jest.requireActual("../fixtures/runtimeApiOperation")
    .runTestApiOperation,
}));
import { classifyHistoricalOfferInvoice } from "../../src/services/historicalOfferEvidence";
import { acceptPurchaseSubscription } from "../../src/services/purchaseReconciliation";
import { getMockStore } from "../../src/repositories/mockStore";
import { getPurchaseRepository } from "../../src/repositories/purchaseAttemptRepository";
import { getOfferUsageRepository } from "../../src/repositories/offerUsageRepository";
import {
  settlementGuildId as guildId,
  settlementCreatedAt as createdAt,
  offerSettlementFixture as fixture,
  retiredPurchaseFixture,
  historicalSettlementFixture as historicalFixture,
} from "../fixtures/offerSettlement";

beforeEach(() => {
  jest.useFakeTimers({ now: createdAt + 5000 });
});
afterEach(() => jest.useRealTimers());

test.each([false, true])(
  "a settled first invoice finalizes only the %s cadence offer once",
  async (annual) => {
    const f = await fixture(annual);
    await acceptPurchaseSubscription(guildId, f.native, f.client);
    const used = await getOfferUsageRepository().get(
      guildId,
      f.offerId,
      "test",
    );
    expect(used).toMatchObject({
      state: "used",
      operationId: "op",
      settlement: {
        invoiceId: "in",
        customerId: "cus",
        subscriptionId: "sub",
        subscriptionItemId: "si",
        amountPaid: annual ? 6000 : 600,
        amountRemaining: 0,
      },
    });
    expect(getMockStore().purchaseAttempts.get(guildId)?.state).toBe(
      "completed",
    );
    f.subscription.latest_invoice = "later-renewal";
    await acceptPurchaseSubscription(guildId, f.native, f.client);
    expect(
      await getOfferUsageRepository().get(guildId, f.offerId, "test"),
    ).toEqual(used);
    expect(
      await getOfferUsageRepository().get(
        guildId,
        annual ? "basic_intro_v1" : "basic_annual_intro_v1",
        "test",
      ),
    ).toBeUndefined();
  },
);

test("a settled credit-covered zero-cash invoice consumes the offer", async () => {
  const f = await fixture();
  f.invoice.amount_paid = 0;
  await acceptPurchaseSubscription(guildId, f.native, f.client);
  expect(
    await getOfferUsageRepository().get(guildId, f.offerId, "test"),
  ).toMatchObject({ state: "used", settlement: { amountPaid: 0 } });
});

test("failed payment leaves use reserved until the same invoice settles", async () => {
  const f = await fixture();
  f.invoice.status = "open";
  f.invoice.amount_paid = 0;
  f.invoice.amount_remaining = 600;
  await acceptPurchaseSubscription(guildId, f.native, f.client);
  expect(
    await getOfferUsageRepository().get(guildId, f.offerId, "test"),
  ).toEqual(f.reserved);
  expect(getMockStore().purchaseAttempts.get(guildId)?.initialInvoiceId).toBe(
    "in",
  );
  f.invoice.status = "paid";
  f.invoice.amount_paid = 600;
  f.invoice.amount_remaining = 0;
  await acceptPurchaseSubscription(guildId, f.native, f.client);
  expect(
    await getOfferUsageRepository().get(guildId, f.offerId, "test"),
  ).toMatchObject({ state: "used" });
});

test.each([
  "customer",
  "subscription",
  "price",
  "coupon",
  "discount",
  "mode",
  "quantity",
  "renewal",
  "proration",
])(
  "rejects mismatched %s invoice evidence without consuming the reserved offer",
  async (change) => {
    const f = await fixture();
    if (change === "customer") f.invoice.customer = "wrong";
    if (change === "subscription")
      f.invoice.parent.subscription_details.subscription = "wrong";
    if (change === "price")
      f.invoice.lines.data[0].pricing.price_details.price = "wrong";
    if (change === "coupon") f.invoice.discounts[0].source.coupon = "wrong";
    if (change === "discount") f.invoice.total_discount_amounts[0].amount = 0;
    if (change === "mode") f.invoice.livemode = true;
    if (change === "quantity") f.invoice.lines.data[0].quantity = 2;
    if (change === "renewal") f.invoice.billing_reason = "subscription_cycle";
    if (change === "proration")
      f.invoice.lines.data[0].parent.subscription_item_details.proration = true;
    await expect(
      acceptPurchaseSubscription(guildId, f.native, f.client),
    ).rejects.toThrow("Offer settlement");
    expect(
      await getOfferUsageRepository().get(guildId, f.offerId, "test"),
    ).toEqual(f.reserved);
  },
);

test.each([false, true])(
  "native inclusive tax first-invoice fields consume the %s offer",
  async (annual) => {
    const f = await fixture(annual);
    f.invoice.total_excluding_tax = annual ? 5607 : 561;
    f.invoice.lines.data[0].subtotal = annual ? 9607 : 961;
    await acceptPurchaseSubscription(guildId, f.native, f.client);
    expect(
      await getOfferUsageRepository().get(guildId, f.offerId, "test"),
    ).toMatchObject({
      state: "used",
      settlement: { amountPaid: annual ? 6000 : 600 },
    });
  },
);
test("a delayed first-payment event consumes the original offer after a later plan change", async () => {
  const f = await fixture();
  f.subscription.latest_invoice = "in-later";
  f.subscription.items.data[0].price.id = "price-pro";
  f.subscription.items.data[0].price.unit_amount = 2400;
  f.subscription.items.data[0].current_period_start += 31 * 86400;
  f.subscription.items.data[0].current_period_end += 31 * 86400;
  await acceptPurchaseSubscription(guildId, f.native, f.client, {
    invoiceId: "in",
  });
  expect(
    await getOfferUsageRepository().get(guildId, f.offerId, "test"),
  ).toMatchObject({
    state: "used",
    settlement: { invoiceId: "in", priceId: "price" },
  });
  expect(getMockStore().purchaseAttempts.get(guildId)?.initialInvoiceId).toBe(
    "in",
  );
});

test("a later renewal recovers the original invoice from its associated completed Checkout", async () => {
  const f = await fixture();
  f.subscription.latest_invoice = "in-renewal";
  f.subscription.items.data[0].current_period_start += 31 * 86400;
  f.subscription.items.data[0].current_period_end += 31 * 86400;
  const renewal = {
    ...f.invoice,
    id: "in-renewal",
    billing_reason: "subscription_cycle",
  };
  f.stripe.invoices.retrieve.mockImplementation(async (id: string) =>
    id === "in-renewal" ? renewal : f.invoice,
  );
  await acceptPurchaseSubscription(guildId, f.native, f.client, {
    invoiceId: "in-renewal",
  });
  expect(f.stripe.checkout.sessions.retrieve).toHaveBeenCalledWith("cs");
  expect(
    await getOfferUsageRepository().get(guildId, f.offerId, "test"),
  ).toMatchObject({
    state: "used",
    settlement: { invoiceId: "in" },
  });
  expect(getMockStore().purchaseAttempts.get(guildId)?.initialInvoiceId).toBe(
    "in",
  );
});

test("a known introductory purchase with missing reservation requires reconciliation", async () => {
  const f = await fixture();
  getMockStore().offerUsages.clear();
  await expect(
    acceptPurchaseSubscription(guildId, f.native, f.client),
  ).rejects.toThrow("Offer settlement");
  expect(getMockStore().purchaseAttempts.get(guildId)?.state).toBe("open");
});

test("the original invoice binding cannot be changed by a retry of the same purchase", async () => {
  const f = await fixture();
  await acceptPurchaseSubscription(guildId, f.native, f.client);
  const repo = getPurchaseRepository();
  const current = (await repo.get(guildId))!;
  await expect(
    repo.compareAndWrite(
      { ...current, revision: "tampered", initialInvoiceId: "in-other" },
      current,
      getMockStore().subscriptions.get(guildId),
    ),
  ).rejects.toThrow("Initial invoice binding");
  expect((await repo.get(guildId))?.initialInvoiceId).toBe("in");
});

test.each([
  [false, 600],
  [true, 6000],
  [false, 0],
  [true, 0],
] as const)(
  "repurchase settles the original %s offer with %s cash before replacing its purchase record",
  async (annual, cashPaid) => {
    const f = await retiredPurchaseFixture(annual);
    f.invoice.amount_paid = cashPaid;
    await expect(f.purchase()).resolves.toContain("checkout.stripe.com/new");
    expect(getMockStore().purchaseAttempts.get(guildId)?.attemptId).not.toBe(
      "op",
    );
    expect(
      await getOfferUsageRepository().get(guildId, f.offerId, "test"),
    ).toMatchObject({
      state: "used",
      operationId: "op",
      settlement: { invoiceId: "in" },
    });
  },
);

async function expectRetainedPurchase(
  f: Awaited<ReturnType<typeof retiredPurchaseFixture>>,
  reason: "purchase_pending" | "purchase_needs_review",
) {
  await expect(f.purchase()).rejects.toMatchObject({ reason });
  expect(getMockStore().purchaseAttempts.get(guildId)?.attemptId).toBe("op");
  expect(f.create).not.toHaveBeenCalled();
}

test("unsettled original payment cannot lose its purchase record during repurchase", async () => {
  const f = await retiredPurchaseFixture();
  f.invoice.status = "open";
  f.invoice.amount_paid = 0;
  f.invoice.amount_remaining = 600;
  await expect(f.purchase()).rejects.toMatchObject({
    reason: "purchase_pending",
  });
  expect(getMockStore().purchaseAttempts.get(guildId)?.attemptId).toBe("op");
  expect(
    await getOfferUsageRepository().get(guildId, f.offerId, "test"),
  ).toEqual(f.reserved);
  expect(f.create).not.toHaveBeenCalled();
});

test("a missing original invoice retains its control record during repurchase", async () => {
  const f = await retiredPurchaseFixture();
  f.subscription.latest_invoice = "";
  await expectRetainedPurchase(f, "purchase_pending");
});

test("a payer mismatch cannot retire the old offer purchase", async () => {
  const f = await retiredPurchaseFixture();
  f.subscription.metadata.discord_id = "unexpected-payer";
  await expectRetainedPurchase(f, "purchase_needs_review");
});

function voidOriginalInvoice(
  invoice: Pick<
    Awaited<ReturnType<typeof fixture>>["invoice"],
    "status" | "amount_paid" | "amount_remaining" | "status_transitions"
  >,
  amountRemaining: number,
  voidedAt: number,
) {
  invoice.status = "void";
  invoice.amount_paid = 0;
  invoice.amount_remaining = amountRemaining;
  invoice.status_transitions.paid_at = null;
  invoice.status_transitions.voided_at = voidedAt;
}

test.each([false, true])(
  "a concurrent revision prevents original settlement or void release (%s)",
  async (voided) => {
    const f = await retiredPurchaseFixture();
    if (voided) {
      voidOriginalInvoice(f.invoice, 600, createdAt / 1000 + 86400);
    }
    const module =
      await import("../../src/repositories/purchaseAttemptRepository");
    const real = module.getPurchaseRepository();
    const spy = jest.spyOn(module, "getPurchaseRepository").mockReturnValue({
      ...real,
      compareAndWrite: async (...args) => {
        const current = getMockStore().purchaseAttempts.get(guildId)!;
        getMockStore().purchaseAttempts.set(guildId, {
          ...current,
          revision: "other-worker",
        });
        return real.compareAndWrite(...args);
      },
    });
    try {
      await expect(f.purchase()).rejects.toMatchObject({
        reason: "purchase_pending",
      });
      expect(getMockStore().purchaseAttempts.get(guildId)?.attemptId).toBe(
        "op",
      );
      expect(
        await getOfferUsageRepository().get(guildId, f.offerId, "test"),
      ).toEqual(f.reserved);
      expect(f.create).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  },
);

test.each([false, true])(
  "a native-voided unpaid %s first invoice releases before repurchase",
  async (annual) => {
    const f = await retiredPurchaseFixture(annual);
    f.subscription.status = "incomplete_expired";
    voidOriginalInvoice(
      f.invoice,
      annual ? 6000 : 600,
      createdAt / 1000 + 86400,
    );
    await expect(f.purchase()).resolves.toContain("checkout.stripe.com/new");
    expect(
      await getOfferUsageRepository().get(guildId, f.offerId, "test"),
    ).toMatchObject({
      state: "unused",
      released: {
        operationId: "op",
        reason: "initial_invoice_voided",
        resourceId: "in",
      },
    });
  },
);

test("uncollectible original invoices retain their owner because payment is still possible", async () => {
  const f = await retiredPurchaseFixture();
  f.invoice.status = "uncollectible";
  f.invoice.amount_paid = 0;
  f.invoice.amount_remaining = 600;
  await expectRetainedPurchase(f, "purchase_pending");
});

test("terminal reconciliation cannot reclaim an already released original reservation", async () => {
  const f = await retiredPurchaseFixture();
  voidOriginalInvoice(f.invoice, 600, createdAt / 1000 + 86400);
  await f.purchase();
  const released = await getOfferUsageRepository().get(
    guildId,
    f.offerId,
    "test",
  );
  getMockStore().purchaseAttempts.set(guildId, {
    ...f.old,
    state: "expired",
    subscriptionId: "sub",
    initialInvoiceId: "in",
  });
  await expect(
    acceptPurchaseSubscription(guildId, f.native, f.client),
  ).resolves.toBeUndefined();
  expect(getMockStore().purchaseAttempts.get(guildId)?.state).toBe("expired");
  expect(
    await getOfferUsageRepository().get(guildId, f.offerId, "test"),
  ).toEqual(released);
});

test("void status without a native void timestamp cannot release the original offer", async () => {
  const f = await retiredPurchaseFixture();
  f.invoice.status = "void";
  f.invoice.amount_paid = 0;
  f.invoice.amount_remaining = 600;
  f.invoice.status_transitions.paid_at = null;
  await expect(f.purchase()).rejects.toThrow("Offer settlement evidence");
  expect(getMockStore().purchaseAttempts.get(guildId)?.attemptId).toBe("op");
  expect(f.create).not.toHaveBeenCalled();
});
test.each([false, true])(
  "terminal webhook releases a native-voided original %s offer and preserves replay",
  async (annual) => {
    const f = await fixture(annual);
    f.subscription.status = "incomplete_expired";
    voidOriginalInvoice(f.invoice, annual ? 6000 : 600, createdAt / 1000 + 5);
    await acceptPurchaseSubscription(guildId, f.native, f.client);
    const released = await getOfferUsageRepository().get(
      guildId,
      f.offerId,
      "test",
    );
    expect(released).toMatchObject({
      state: "unused",
      released: { reason: "initial_invoice_voided", resourceId: "in" },
    });
    expect(getMockStore().purchaseAttempts.get(guildId)).toMatchObject({
      state: "expired",
      initialInvoiceId: "in",
    });
    await expect(
      acceptPurchaseSubscription(guildId, f.native, f.client),
    ).resolves.toBeUndefined();
    expect(
      await getOfferUsageRepository().get(guildId, f.offerId, "test"),
    ).toEqual(released);
  },
);

test.each([false, true])(
  "historical %s offer uses immutable invoice metadata after current plan changes",
  async (annual) => {
    const f = await historicalFixture(annual);
    f.subscription.metadata.intro_offer_id = "";
    const result = classifyHistoricalOfferInvoice(
      f.nativeInvoice,
      f.nativePrice,
      f.scope,
    );
    expect(result).toMatchObject({
      kind: "settled",
      offerId: f.offerId,
      originalOperationId: "op",
      settlement: { invoiceId: "in", amountPaid: annual ? 6000 : 600 },
    });
    expect(getMockStore().purchaseAttempts.get(guildId)?.state).toBe("open");
  },
);

test("credit-covered historical payment is use even when no cash was collected", async () => {
  const f = await historicalFixture();
  f.invoice.amount_paid = 0;
  expect(
    classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
  ).toMatchObject({ kind: "settled", settlement: { amountPaid: 0 } });
});

test("ordinary historical payments consume no offer", async () => {
  const f = await historicalFixture();
  f.metadata.intro_offer_id = "";
  f.metadata.intro_offer_coupon_id = "";
  f.invoice.discounts = [];
  f.invoice.total_discount_amounts = [];
  f.invoice.lines.data[0].discount_amounts = [];
  f.invoice.amount_paid = 1000;
  expect(
    classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
  ).toEqual({ kind: "ordinary" });
});

test("a discounted historical invoice without original offer identity stays unresolved", async () => {
  const f = await historicalFixture();
  f.metadata.intro_offer_id = "";
  f.metadata.intro_offer_coupon_id = "";
  expect(
    classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
  ).toMatchObject({ kind: "unresolved" });
});

test("historical invoice currency must match its offer even when its line currency matches", async () => {
  const f = await historicalFixture();
  f.invoice.currency = "eur";
  expect(() =>
    classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
  ).toThrow();
});
test.each(["open", "uncollectible"])(
  "historical %s invoice remains unresolved",
  async (status) => {
    const f = await historicalFixture();
    f.invoice.status = status;
    f.invoice.amount_paid = 0;
    f.invoice.amount_remaining = 600;
    f.invoice.status_transitions.paid_at = null;
    expect(
      classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
    ).toMatchObject({
      kind: "unresolved",
      offerId: f.offerId,
      invoiceId: "in",
    });
  },
);

test("historical terminal void proves only an unpaid attempt, not server-wide unused history", async () => {
  const f = await historicalFixture();
  voidOriginalInvoice(f.invoice, 600, createdAt / 1000 + 5);
  expect(
    classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
  ).toMatchObject({ kind: "unpaid_void", offerId: f.offerId, invoiceId: "in" });
});

test.each(["guild", "mode", "cutoff", "price", "coupon"])(
  "historical %s mismatch cannot become imported use",
  async (mismatch) => {
    const f = await historicalFixture();
    if (mismatch === "guild") f.metadata.guild_id = "222222222222222222";
    if (mismatch === "mode") f.invoice.livemode = true;
    if (mismatch === "cutoff") f.scope.createdBefore = createdAt / 1000 - 1;
    if (mismatch === "price") f.invoice.lines.data[0].amount = 999;
    if (mismatch === "coupon") f.metadata.intro_offer_coupon_id = "different";
    expect(() =>
      classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
    ).toThrow();
  },
);

test("partial historical introductory identity is unresolved, not an ordinary payment", async () => {
  const f = await historicalFixture();
  f.metadata.intro_offer_id = "";
  expect(
    classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
  ).toMatchObject({ kind: "unresolved", reason: "unsupported_identity" });
});
test("historical use rejects a mismatched original price cadence", async () => {
  const f = await historicalFixture();
  f.nativePrice.recurring!.interval = "year";
  expect(() =>
    classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
  ).toThrow();
});
test("an archived historical price remains valid evidence for paid offer use", async () => {
  const f = await historicalFixture();
  f.nativePrice.active = false;
  expect(
    classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
  ).toMatchObject({ kind: "settled" });
});

test.each(["duration", "percentage", "currency", "mode", "product"])(
  "historical %s campaign mismatch cannot become use",
  async (mismatch) => {
    const f = await historicalFixture();
    if (mismatch === "duration") {
      f.coupon.duration = "once";
      f.coupon.duration_in_months = null;
    }
    if (mismatch === "percentage") f.coupon.percent_off = 20;
    if (mismatch === "currency")
      Object.assign(f.coupon, { currency: "eur", amount_off: 400 });
    if (mismatch === "mode") f.coupon.livemode = true;
    if (mismatch === "product") f.coupon.applies_to.products = ["prod-other"];
    expect(() =>
      classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
    ).toThrow();
  },
);
test("missing expanded historical campaign remains unresolved", async () => {
  const f = await historicalFixture();
  Object.assign(f.invoice.discounts[0].source, { coupon: "coupon" });
  expect(
    classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
  ).toMatchObject({ kind: "unresolved", reason: "missing_campaign" });
});

test.each([false, true])(
  "historical %s inclusive tax uses gross evidence rather than net subtotal",
  async (annual) => {
    const f = await historicalFixture(annual);
    f.invoice.lines.data[0].subtotal = annual ? 9607 : 961;
    f.invoice.total_excluding_tax = annual ? 5607 : 561;
    expect(
      classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
    ).toMatchObject({
      kind: "settled",
      settlement: { amountPaid: annual ? 6000 : 600 },
    });
  },
);
test("deleted historical campaign evidence remains unresolved", async () => {
  const f = await historicalFixture();
  Object.assign(f.invoice.discounts[0].source, {
    coupon: { id: "coupon", deleted: true },
  });
  expect(
    classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
  ).toMatchObject({ kind: "unresolved", reason: "missing_campaign" });
});
test("draft metadata without discounts does not prove ordinary finalized history", async () => {
  const f = await historicalFixture();
  f.invoice.status = "draft";
  f.metadata.intro_offer_id = "";
  f.metadata.intro_offer_coupon_id = "";
  f.invoice.discounts = [];
  f.invoice.total_discount_amounts = [];
  f.invoice.lines.data[0].discount_amounts = [];
  expect(
    classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
  ).toMatchObject({ kind: "unresolved" });
});

test("truncated historical lines cannot prove an ordinary undiscounted payment", async () => {
  const f = await historicalFixture();
  f.metadata.intro_offer_id = "";
  f.metadata.intro_offer_coupon_id = "";
  f.invoice.discounts = [];
  f.invoice.total_discount_amounts = [];
  f.invoice.lines.data[0].discount_amounts = [];
  f.invoice.lines.has_more = true;
  expect(
    classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
  ).toMatchObject({ kind: "unresolved" });
});
test("null historical campaign returns unresolved evidence", async () => {
  const f = await historicalFixture();
  Object.assign(f.invoice.discounts[0].source, { coupon: null });
  expect(
    classifyHistoricalOfferInvoice(f.nativeInvoice, f.nativePrice, f.scope),
  ).toMatchObject({ kind: "unresolved", reason: "missing_campaign" });
});
