/** @jest-environment node */
import "../fixtures/admittedApi";
import { reconcileSubscription } from "../../src/services/subscriptionReconciliation";
import { getRenewalRecoveryView } from "../../src/services/renewalRecoveryView";
import * as renewalProvider from "../../src/services/renewalRecoveryProvider";
import { config } from "../../src/services/configService";
import { getMockStore, resetMockStore } from "../../src/repositories/mockStore";
import { getRenewalRecoveryRepository } from "../../src/repositories/renewalRecoveryRepository";
import {
  trackPaidRenewalPeriod,
  cancelRenewalRecovery,
  cancelScheduledRenewalRecovery,
  reconcileRenewalRecovery,
} from "../../src/services/renewalRecoveryService";
import { fundedInvoice, paidEndsAt } from "../fixtures/renewalStripe";
import { renewalSubscription } from "../fixtures/renewal";
import {
  renewalRecoveryFixture as fixture,
  installRenewalRecoveryTestState,
} from "../fixtures/renewalRecoveryService";

installRenewalRecoveryTestState();

test("discovers failed renewal from the saved paid boundary when webhooks are dropped", async () => {
  const f = fixture();
  await f.track();
  f.fail();
  const record = await f.refresh();
  expect(record).toMatchObject({
    state: "grace",
    endsAt: paidEndsAt + 3600 + 172800,
    enforcementAccepted: true,
    paid: { tier: "basic" },
  });
  const later = await f.refresh(paidEndsAt + 9000);
  expect(later).toMatchObject({ endsAt: paidEndsAt + 3600 + 172800 });
});

test.each(["basic", "pro"] as const)(
  "tracks %s monthly and annual paid periods",
  async (tier) => {
    for (const interval of ["month", "year"] as const) {
      resetMockStore();
      getMockStore().subscriptions.set(
        renewalSubscription.guildId,
        structuredClone(renewalSubscription),
      );
      const f = fixture();
      const price = f.subscription.items.data[0].price;
      price.lookup_key = `chronote_${tier}_${interval === "month" ? "monthly" : "annual"}`;
      if (!price.recurring) throw new Error("Missing recurring fixture");
      price.recurring.interval = interval;
      await f.track();
      expect(
        (
          await getRenewalRecoveryRepository().getCurrent(
            renewalSubscription.guildId,
          )
        )?.paid,
      ).toMatchObject({ tier, interval });
    }
  },
);
test("keeps draft, unattempted and unknown invoice states out of failed-payment grace", async () => {
  const f = fixture();
  await f.track();
  f.fail();
  f.renewal.status = "draft";
  f.renewal.attempted = false;
  f.renewal.status_transitions.finalized_at = null;
  expect(await f.refresh()).toMatchObject({
    state: "watching",
    enforcementAccepted: false,
  });
});
test("does not adopt a new grace or block billing while the flag is off", async () => {
  const f = fixture();
  await f.track();
  f.fail();
  config.stripe.renewalGraceEnabled = false;
  expect(await f.refresh()).toMatchObject({
    state: "grace",
    enforcementAccepted: false,
  });
  expect(
    getMockStore().renewalRecoveryPointers.get(renewalSubscription.guildId)
      ?.blocking,
  ).toBe(false);
});
test.each(["ordinary", "foreign_operation"] as const)(
  "does not use passive coverage to authorize %s cancellation",
  async (scope) => {
    const f = fixture();
    await f.track();
    f.fail();
    config.stripe.renewalGraceEnabled = false;
    await f.refresh();
    const input = {
      stripe: f.stripe,
      guildId: renewalSubscription.guildId,
      payerId: f.subscription.metadata.discord_id,
      now: paidEndsAt + 4001,
    };
    await expect(
      scope === "ordinary"
        ? cancelRenewalRecovery(input)
        : cancelScheduledRenewalRecovery({
            ...input,
            operationId: "other_operation",
          }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.requests.some((request) => request.method !== "GET")).toBe(false);
    expect(
      await getRenewalRecoveryRepository().getCurrent(input.guildId),
    ).toMatchObject({ state: "grace", enforcementAccepted: false });
  },
);

test.each(["customer", "mode", "credited", "first_purchase", "funding"])(
  "rejects unsafe renewal evidence: %s",
  async (mismatch) => {
    const f = fixture();
    await f.track();
    f.fail();
    if (mismatch === "customer") f.renewal.customer = "cus_other";
    if (mismatch === "mode") f.renewal.livemode = true;
    if (mismatch === "credited") f.renewal.pre_payment_credit_notes_amount = 10;
    if (mismatch === "first_purchase")
      f.renewal.billing_reason = "subscription_create";
    if (mismatch === "funding")
      f.renewal.metadata.chronote_invoice_role = "funding";
    await expect(f.refresh()).rejects.toThrow();
    expect(
      (
        await getRenewalRecoveryRepository().getCurrent(
          renewalSubscription.guildId,
        )
      )?.state,
    ).toBe("watching");
  },
);
test.each(["void", "uncollectible"] as const)(
  "keeps an unattempted terminal %s renewal cancelable during its original grace",
  async (status) => {
    const f = fixture();
    await f.track();
    f.fail();
    f.renewal.status = status;
    f.renewal.attempted = false;
    f.renewal.hosted_invoice_url = null;
    if (status === "void") f.renewal.amount_remaining = 0;
    const grace = await f.refresh();
    expect(grace).toMatchObject({
      state: "grace",
      enforcementAccepted: true,
      endsAt: paidEndsAt + 3600 + 172800,
    });
    expect(
      await getRenewalRecoveryView({
        stripe: f.stripe,
        guildId: renewalSubscription.guildId,
        payerId: f.subscription.metadata.discord_id,
        now: paidEndsAt + 4001,
      }),
    ).toMatchObject({
      status: "grace",
      canManage: true,
      paymentUrl: null,
      amountDue: status === "void" ? null : 1000,
    });
  },
);

test("accepts a paid period funded by customer credit without requiring paid cash", async () => {
  const f = fixture();
  const invoice = f.invoices.get(fundedInvoice.id);
  if (!invoice) throw new Error("Missing invoice");
  invoice.amount_paid = 0;
  invoice.amount_due = 0;
  invoice.starting_balance = -1000;
  await f.track();
  expect(
    (
      await getRenewalRecoveryRepository().getCurrent(
        renewalSubscription.guildId,
      )
    )?.paid.invoiceId,
  ).toBe(fundedInvoice.id);
});
test("refuses to reuse reversed paid service and ignores an old subscription after replacement", async () => {
  const f = fixture();
  const invoice = f.invoices.get(fundedInvoice.id);
  if (!invoice) throw new Error("Missing invoice");
  invoice.post_payment_credit_notes_amount = 1000;
  await expect(f.track()).rejects.toThrow();
  invoice.post_payment_credit_notes_amount = 0;
  await f.track();
  f.fail();
  getMockStore().subscriptions.set(renewalSubscription.guildId, {
    ...renewalSubscription,
    stripeSubscriptionId: "sub_new",
    stripeSyncRevision: "new",
  });
  expect((await f.refresh())?.state).toBe("watching");
  expect(
    f.requests.filter((request) => request.path === "/v1/invoices"),
  ).toHaveLength(0);
});

test("accepts the provider's expanded price reference on a renewal service line", async () => {
  const f = fixture();
  await f.track();
  f.fail();
  const pricing = f.renewal.lines.data[0].pricing;
  if (!pricing?.price_details) throw new Error("Missing price fixture");
  pricing.price_details = {
    ...pricing.price_details,
    price: f.subscription.items.data[0].price,
  };
  expect(await f.refresh()).toMatchObject({ state: "grace" });
});

test("a paid renewal completes access reconciliation and queues its next paid period", async () => {
  const f = fixture();
  await f.track();
  f.fail();
  const grace = await f.refresh();
  if (!grace) throw new Error("Expected grace");
  f.renewal.status = "paid";
  f.renewal.amount_remaining = 0;
  f.subscription.status = "active";
  await reconcileRenewalRecovery({
    stripe: f.stripe,
    guildId: grace.guildId,
    now: paidEndsAt + 5000,
  });
  expect(
    await getRenewalRecoveryRepository().getCurrent(grace.guildId),
  ).toMatchObject({ state: "watching", paid: { invoiceId: f.renewal.id } });
  expect(
    getMockStore().renewalRecoveryPointers.get(grace.guildId)?.blocking,
  ).toBe(false);
});

test("disabled coverage binds the original deadline without access enforcement or financial cleanup", async () => {
  const f = fixture();
  await f.track();
  f.fail();
  config.stripe.renewalGraceEnabled = false;
  const record = await f.refresh();
  if (!record || record.state !== "grace")
    throw new Error("Expected bound coverage");
  const provider = jest.spyOn(renewalProvider, "cancelUnpaidRenewal");
  await reconcileRenewalRecovery({
    stripe: f.stripe,
    guildId: record.guildId,
    now: record.endsAt + 500,
  });
  expect(provider).not.toHaveBeenCalled();
  provider.mockRestore();
  config.stripe.renewalGraceEnabled = true;
  expect(await f.refresh(record.endsAt + 1000)).toMatchObject({
    state: "grace",
    enforcementAccepted: true,
    endsAt: record.endsAt,
  });
});

test("the normal paid writer records coverage before acknowledgment while enforcement is off", async () => {
  const f = fixture();
  config.stripe.renewalGraceEnabled = false;
  await reconcileSubscription(
    f.stripe,
    renewalSubscription.guildId,
    f.subscription.id,
  );
  expect(
    await getRenewalRecoveryRepository().getCurrent(
      renewalSubscription.guildId,
    ),
  ).toMatchObject({
    state: "watching",
    writerVersion: "renewal-grace-v1",
    enforcementAccepted: false,
    paid: { invoiceId: fundedInvoice.id },
  });
});

test("tracks the paid Pro upgrade even when its renewal date is unchanged", async () => {
  const f = fixture();
  await f.track();
  const item = f.subscription.items.data[0];
  item.price.id = "price_upgraded_pro";
  item.price.lookup_key = "chronote_pro_monthly";
  const invoice = {
    ...fundedInvoice,
    lines: {
      ...fundedInvoice.lines,
      data: fundedInvoice.lines.data.map((line) => ({
        ...line,
        pricing: line.pricing
          ? {
              ...line.pricing,
              price_details: line.pricing.price_details
                ? { ...line.pricing.price_details }
                : null,
            }
          : null,
      })),
    },
  };
  invoice.id = "in_upgrade";
  invoice.lines.data[0].invoice = invoice.id;
  const pricing = invoice.lines.data[0].pricing?.price_details;
  if (!pricing) throw new Error("Missing fixture pricing");
  pricing.price = item.price.id;
  f.invoices.set(invoice.id, invoice);
  f.subscription.latest_invoice = invoice.id;
  await trackPaidRenewalPeriod({
    stripe: f.stripe,
    guildId: renewalSubscription.guildId,
    subscriptionId: f.subscription.id,
    invoiceId: invoice.id,
    now: paidEndsAt - 100,
  });
  expect(
    await getRenewalRecoveryRepository().getCurrent(
      renewalSubscription.guildId,
    ),
  ).toMatchObject({
    state: "watching",
    paid: {
      tier: "pro",
      priceId: item.price.id,
      invoiceId: invoice.id,
      periodEnd: paidEndsAt,
    },
  });
});

test("retries a concurrent registration using fresh ownership and paid proof", async () => {
  const f = fixture();
  const repository =
    await import("../../src/repositories/renewalRecoveryRepository");
  const repo = repository.getRenewalRecoveryRepository();
  const register = jest
    .fn()
    .mockResolvedValueOnce(false)
    .mockImplementation(repo.register);
  const spy = jest
    .spyOn(repository, "getRenewalRecoveryRepository")
    .mockReturnValue({ ...repo, register });
  try {
    await expect(f.track()).resolves.toBeUndefined();
    expect(register).toHaveBeenCalledTimes(2);
    expect(await repo.getCurrent(renewalSubscription.guildId)).toMatchObject({
      state: "watching",
    });
  } finally {
    spy.mockRestore();
  }
});

function advanceRenewalPeriod(
  f: ReturnType<typeof fixture>,
  {
    start,
    status,
    invoiceId,
    lineId,
  }: {
    start: number;
    status: "paid" | "open";
    invoiceId: string;
    lineId?: string;
  },
) {
  const end = start + 2592000;
  const current = {
    ...f.renewal,
    id: invoiceId,
    status,
    amount_paid: status === "paid" ? 1000 : 0,
    amount_remaining: status === "paid" ? 0 : 1000,
    created: start,
    status_transitions: {
      ...f.renewal.status_transitions,
      finalized_at: start,
    },
    lines: {
      ...f.renewal.lines,
      data: f.renewal.lines.data.map((line) => ({
        ...line,
        id: lineId ?? line.id,
        invoice: invoiceId,
        period: { start, end },
      })),
    },
  };
  f.invoices.set(current.id, current);
  f.subscription.latest_invoice = current.id;
  f.subscription.status = status === "paid" ? "active" : "past_due";
  f.subscription.items.data[0].current_period_start = start;
  f.subscription.items.data[0].current_period_end = end;
  return current;
}

test.each(["paid", "open"] as const)(
  "catches up an old watch to the latest verified paid basis before the current %s renewal",
  async (status) => {
    const f = fixture();
    await f.track();
    f.fail();
    f.renewal.status = "paid";
    f.renewal.amount_remaining = 0;
    f.renewal.amount_paid = 1000;
    const start = f.renewal.lines.data[0].period.end;
    const current = advanceRenewalPeriod(f, {
      start,
      status,
      invoiceId: "in_second_renewal",
      lineId: "il_second",
    });
    expect(await f.refresh(start + 10)).toMatchObject(
      status === "paid"
        ? {
            state: "watching",
            paid: { invoiceId: current.id, periodEnd: start + 2592000 },
          }
        : {
            state: "grace",
            paid: { invoiceId: f.renewal.id, periodEnd: start },
            endsAt: start + 172800,
          },
    );
    expect(
      (
        await getRenewalRecoveryRepository().listDue({
          mode: "test",
          now: start + 172800,
          limit: 100,
        })
      ).keys,
    ).toHaveLength(status === "paid" ? 0 : 1);
  },
);

test.each(["paid", "open"] as const)(
  "repairs a paid projection after the provider has advanced to another %s period",
  async (status) => {
    const f = fixture();
    await f.track();
    f.fail();
    await f.refresh();
    f.renewal.status = "paid";
    f.renewal.amount_paid = 1000;
    f.renewal.amount_remaining = 0;
    expect(await f.refresh()).toMatchObject({
      state: "paid",
      projection: { state: "pending" },
    });
    const item = f.subscription.items.data[0];
    const start = item.current_period_end;
    const current = advanceRenewalPeriod(f, {
      start,
      status,
      invoiceId: "in_later_projection",
    });
    await expect(
      reconcileRenewalRecovery({
        stripe: f.stripe,
        guildId: renewalSubscription.guildId,
        now: start + 10,
      }),
    ).resolves.toBeUndefined();
    expect(
      await getRenewalRecoveryRepository().getCurrent(
        renewalSubscription.guildId,
      ),
    ).toMatchObject(
      status === "paid"
        ? { state: "watching", paid: { invoiceId: current.id } }
        : {
            state: "grace",
            paid: { invoiceId: f.renewal.id },
            endsAt: start + 172800,
          },
    );
  },
);
