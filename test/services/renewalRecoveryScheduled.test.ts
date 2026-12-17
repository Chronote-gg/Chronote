/** @jest-environment node */
import "../fixtures/admittedApi";
import { resolveRenewalAccess } from "../../src/services/renewalRecoveryAccess";
import { getRenewalRecoveryView } from "../../src/services/renewalRecoveryView";
import { offerUsageKey, offerUsageSchema } from "../../src/types/offerUsage";
import { renewalRecoveryKey } from "../../src/types/renewalRecovery";
import { classifyChangeHistory } from "../../src/services/billingChangeHistory";
import { cancelBillingChange } from "../../src/services/billingChangeService";
import { config } from "../../src/services/configService";
import { getMockStore } from "../../src/repositories/mockStore";
import { getRenewalRecoveryRepository } from "../../src/repositories/renewalRecoveryRepository";
import {
  completeRenewalPaidProjection,
  trackPaidRenewalPeriod,
} from "../../src/services/renewalRecoveryService";
import { changeOperation } from "../fixtures/billingChange";
import { remainingDiscount, paidEndsAt } from "../fixtures/renewalStripe";
import { renewalSubscription } from "../fixtures/renewal";
import {
  mockPayerCancellation,
  requireRenewalGrace,
} from "../fixtures/renewalRecoveryCancellation";
import {
  renewalRecoveryFixture as fixture,
  installRenewalRecoveryTestState,
} from "../fixtures/renewalRecoveryService";

installRenewalRecoveryTestState();

test("recognizes a scheduled downgrade but treats its old metadata as ordinary next cycle", async () => {
  const { f, operation } = await scheduledFixture();
  expect(await f.refresh()).toMatchObject({
    state: "grace",
    scheduledOperationId: operation.operationId,
    paid: { tier: "pro" },
  });
  f.renewal.status = "paid";
  f.renewal.amount_remaining = 0;
  expect(await f.refresh()).toMatchObject({
    state: "paid",
    projection: { state: "pending" },
  });
  const beforeProjection = getMockStore().renewalRecoveryPointers.get(
    renewalSubscription.guildId,
  );
  expect(beforeProjection?.blocking).toBe(true);
  expect(
    (
      await getRenewalRecoveryRepository().listDue({
        mode: "test",
        now: paidEndsAt + 4000,
        limit: 100,
      })
    ).keys,
  ).toContain(beforeProjection?.key);
  const saved = {
    ...renewalSubscription,
    status: "active",
    tier: "basic",
    priceId: "price_basic",
  };
  getMockStore().subscriptions.set(saved.guildId, saved);
  f.subscription.status = "active";
  await completeRenewalPaidProjection(saved.guildId, f.subscription, saved);
  expect(
    getMockStore().renewalRecoveryPointers.get(saved.guildId)?.blocking,
  ).toBe(false);
  expect(
    (
      await getRenewalRecoveryRepository().listDue({
        mode: "test",
        now: paidEndsAt + 4000,
        limit: 100,
      })
    ).keys,
  ).not.toContain(beforeProjection?.key);
  await trackPaidRenewalPeriod({
    stripe: f.stripe,
    guildId: renewalSubscription.guildId,
    subscriptionId: f.subscription.id,
    invoiceId: f.renewal.id,
    now: paidEndsAt + 4000,
  });
  const next = {
    ...f.renewal,
    id: "in_following",
    status: "open" as const,
    amount_remaining: 1000,
    created: f.renewal.lines.data[0].period.end,
    status_transitions: {
      ...f.renewal.status_transitions,
      finalized_at: f.renewal.lines.data[0].period.end,
    },
    lines: {
      ...f.renewal.lines,
      data: f.renewal.lines.data.map((line) => ({
        ...line,
        id: "il_following",
        period: { start: line.period.end, end: line.period.end + 2592000 },
      })),
    },
  };
  f.invoices.set(next.id, next);
  f.subscription.latest_invoice = next.id;
  f.subscription.items.data[0].current_period_start =
    next.lines.data[0].period.start;
  f.subscription.items.data[0].current_period_end =
    next.lines.data[0].period.end;
  expect(await f.refresh(next.created + 100)).toMatchObject({
    state: "grace",
    scheduledOperationId: null,
  });
});

async function scheduledFixture(withOffer = false) {
  const f = fixture();
  f.subscription.items.data[0].price.lookup_key = "chronote_pro_monthly";
  await f.track();
  f.fail();
  f.subscription.items.data[0].price.id = "price_basic";
  f.subscription.items.data[0].price.lookup_key = "chronote_basic_monthly";
  const pricing = f.renewal.lines.data[0].pricing;
  if (!pricing?.price_details) throw new Error("Missing price fixture");
  pricing.price_details = { ...pricing.price_details, price: "price_basic" };
  const operation = {
    ...changeOperation,
    payerId: f.subscription.metadata.discord_id,
    timing: "renewal" as const,
    state: "scheduled" as const,
    scheduleId: "sub_sched",
    consent: { at: paidEndsAt - 100, quoteRevision: changeOperation.revision },
    source: {
      ...changeOperation.source,
      customerId: "cus_renewal",
      periodEnd: paidEndsAt,
    },
    target: {
      ...changeOperation.target,
      priceId: "price_basic",
      unitAmount: 1000,
      selection: {
        tier: "basic" as const,
        interval: "month" as const,
        expectedOffer: "none" as const,
      },
    },
  };
  if (withOffer) {
    operation.target.offer = {
      id: "basic_intro_v1",
      authority: {
        guildId: operation.guildId,
        mode: "test",
        offerId: "basic_intro_v1",
        accountId: "acct_owned",
        coverageRevision: "coverage",
        boundaryRevision: "boundary",
        writerImageDigest: "sha256:" + "a".repeat(64),
      },
      terms: {
        interval: "month",
        currency: "usd",
        priceId: "price_basic",
        couponId: "co_monthly",
        regularUnitAmount: 1000,
        discountedUnitAmount: 600,
        durationMonths: 3,
      },
    };
    getMockStore().offerUsages.set(
      offerUsageKey(operation.guildId, "basic_intro_v1", "test"),
      offerUsageSchema.parse({
        guildId: operation.guildId,
        mode: "test",
        offerId: "basic_intro_v1",
        revision: "reserved",
        state: "reserved",
        operationId: operation.operationId,
        reservedAt: operation.createdAt * 1000,
        terms: operation.target.offer.terms,
      }),
    );
  }
  getMockStore().billingChangeOperations.set(
    `CHANGE_OP#${operation.guildId}#${operation.operationId}`,
    operation,
  );
  f.renewal.parent = {
    type: "subscription_details",
    quote_details: null,
    subscription_details: {
      subscription: f.subscription.id,
      metadata: { chronote_change_operation: operation.operationId },
    },
  };
  getMockStore().billingChangeControls.set(
    `CHANGE_CONTROL#${operation.guildId}`,
    { operationId: operation.operationId },
  );
  return { f, operation };
}
test.each([
  [false, true],
  [true, true],
  [false, false],
  [true, false],
] as const)(
  "cancels an applied unpaid schedule and releases its old operation control (offer=%s, enforcement=%s)",
  async (withOffer, enforcement) => {
    config.stripe.renewalGraceEnabled = enforcement;
    const { f, operation } = await scheduledFixture(withOffer);
    const grace = await requireRenewalGrace(f);
    const { payer, provider } = mockPayerCancellation();
    provider.mockImplementation(async (input) => {
      if (input.recovery.state !== "canceling")
        throw new Error("Expected cancellation");
      f.subscription.status = "canceled";
      f.subscription.metadata.chronote_renewal_recovery = renewalRecoveryKey(
        input.recovery,
      );
      await input.onReceipt({
        ...input.recovery,
        revision: "native-canceled",
        receipts: {
          ...input.recovery.receipts,
          creditNoteId: "cn_owned",
          canceled: true,
          collectionRestored: true,
          collectionToRestore: [],
        },
      });
      return "canceled";
    });
    try {
      const result = await cancelBillingChange({
        stripe: f.stripe,
        guildId: operation.guildId,
        payerId: operation.payerId,
        operationId: operation.operationId,
        now: paidEndsAt + 4001,
      });
      expect(result).toMatchObject({ state: "canceled" });
      if (withOffer)
        expect(
          getMockStore().offerUsages.get(
            offerUsageKey(operation.guildId, "basic_intro_v1", "test"),
          ),
        ).toMatchObject({
          state: "unused",
          released: {
            reason: "schedule_canceled",
            operationId: operation.operationId,
          },
        });
      expect(
        await classifyChangeHistory(f.renewal, {
          guildId: operation.guildId,
          mode: "test",
          accountId: "acct_owned",
          createdBefore: paidEndsAt + 8000,
        }),
      ).toEqual({ kind: "ordinary" });
      expect(
        getMockStore().billingChangeOperations.get(
          `CHANGE_OP#${operation.guildId}#${operation.operationId}`,
        ),
      ).toMatchObject({ state: "canceled", reconciled: true });
      expect(
        getMockStore().billingChangeControls.has(
          `CHANGE_CONTROL#${operation.guildId}`,
        ),
      ).toBe(false);
      expect(
        getMockStore().renewalRecoveryPointers.get(operation.guildId)?.blocking,
      ).toBe(false);
      expect(
        await getRenewalRecoveryRepository().getCurrent(operation.guildId),
      ).toMatchObject({
        state: "canceled",
        endsAt: grace.endsAt,
        enforcementAccepted: enforcement,
      });
      if (!enforcement)
        expect(
          await resolveRenewalAccess(
            getMockStore().subscriptions.get(operation.guildId),
            paidEndsAt + 4002,
          ),
        ).toBeUndefined();
    } finally {
      payer.mockRestore();
      provider.mockRestore();
    }
  },
);

test.each(["observation", "paid_basis"] as const)(
  "expands the reserved scheduled offer evidence during %s",
  async (path) => {
    const { readRenewalPaidBasis } =
      await import("../../src/services/renewalRecoveryEvidence");
    const { f, operation } = await scheduledFixture(true);
    f.requireCouponExpansion();
    await f.refresh();
    const discount = {
      ...remainingDiscount,
      id: "di_owned_offer",
      source: { type: "coupon" as const, coupon: "co_monthly" },
    };
    f.renewal.status = "paid";
    f.renewal.amount_remaining = 0;
    f.renewal.amount_paid = 600;
    f.renewal.amount_due = 600;
    f.renewal.total = 600;
    f.renewal.discounts = [discount];
    f.renewal.total_discount_amounts = [{ amount: 400, discount: discount.id }];
    f.renewal.lines.data[0].discount_amounts = [
      { amount: 400, discount: discount.id },
    ];
    if (path === "observation")
      expect(await f.refresh()).toMatchObject({ state: "paid" });
    else
      expect(
        await readRenewalPaidBasis(
          f.stripe,
          f.subscription,
          operation.guildId,
          f.renewal.id,
        ),
      ).toMatchObject({ invoiceId: f.renewal.id, tier: "basic" });
  },
);

test("does not adopt or grant an underpaid scheduled target through renewal recovery", async () => {
  const { readRenewalPaidBasis } =
    await import("../../src/services/renewalRecoveryEvidence");
  const { f, operation } = await scheduledFixture();
  operation.target.unitAmount = 1000;
  await f.refresh();
  f.renewal.status = "paid";
  f.renewal.amount_remaining = 0;
  f.renewal.amount_paid = 800;
  f.renewal.total = 800;
  f.renewal.total_discount_amounts = [
    { amount: 200, discount: "di_unreviewed" },
  ];
  f.renewal.lines.data[0].invoice = f.renewal.id;
  f.renewal.lines.data[0].discount_amounts = [
    { amount: 200, discount: "di_unreviewed" },
  ];
  await expect(f.refresh()).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(
    readRenewalPaidBasis(
      f.stripe,
      f.subscription,
      operation.guildId,
      f.renewal.id,
    ),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(
    await getRenewalRecoveryRepository().getCurrent(operation.guildId),
  ).toMatchObject({ state: "grace" });
});

test("billing status names the selected Basic plan separately from prior Pro access", async () => {
  const { f, operation } = await scheduledFixture();
  await f.refresh();
  expect(
    await getRenewalRecoveryView({
      stripe: f.stripe,
      guildId: operation.guildId,
      payerId: operation.payerId,
      now: paidEndsAt + 4001,
    }),
  ).toMatchObject({
    status: "grace",
    priorTier: "pro",
    selectedTier: "basic",
    scheduledChange: true,
  });
});
