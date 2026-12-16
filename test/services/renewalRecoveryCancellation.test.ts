/** @jest-environment node */
import "../fixtures/admittedApi";
import { resolveRenewalAccess } from "../../src/services/renewalRecoveryAccess";
import { reconcileSubscription } from "../../src/services/subscriptionReconciliation";
import { getRenewalRecoveryView } from "../../src/services/renewalRecoveryView";
import { renewalRecoveryKey } from "../../src/types/renewalRecovery";
import * as renewalProvider from "../../src/services/renewalRecoveryProvider";
import { getMockStore } from "../../src/repositories/mockStore";
import { getRenewalRecoveryRepository } from "../../src/repositories/renewalRecoveryRepository";
import {
  cancelRenewalRecovery,
  reconcileRenewalRecovery,
} from "../../src/services/renewalRecoveryService";
import { fundedInvoice, paidEndsAt } from "../fixtures/renewalStripe";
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

function failedCancellationAtExpiry(
  f: ReturnType<typeof fixture>,
  grace: Awaited<ReturnType<typeof requireRenewalGrace>>,
  message: string,
) {
  const provider = jest
    .spyOn(renewalProvider, "cancelUnpaidRenewal")
    .mockRejectedValue(new Error(message));
  const reconcile = () =>
    reconcileRenewalRecovery({
      stripe: f.stripe,
      guildId: grace.guildId,
      now: grace.endsAt,
    });
  return { provider, reconcile };
}

test("explicit cancellation keeps its grace deadline and releases billing only after saved Free access", async () => {
  const f = fixture();
  await f.track();
  f.fail();
  const grace = await requireRenewalGrace(f);
  const { payer, provider } = mockPayerCancellation();
  provider.mockImplementation(async (input) => {
    if (input.recovery.state !== "canceling")
      throw new Error("Expected cancellation");
    await input.onReceipt({
      ...input.recovery,
      revision: "native-canceled",
      receipts: {
        ...input.recovery.receipts,
        canceled: true,
        collectionRestored: true,
        collectionToRestore: [],
      },
    });
    f.subscription.status = "canceled";
    return "canceled";
  });
  try {
    await cancelRenewalRecovery({
      stripe: f.stripe,
      guildId: grace.guildId,
      payerId: grace.payerId,
      now: paidEndsAt + 4001,
    });
    expect(
      await getRenewalRecoveryRepository().getCurrent(grace.guildId),
    ).toMatchObject({ state: "canceled", endsAt: grace.endsAt });
    expect(
      getMockStore().renewalRecoveryPointers.get(grace.guildId)?.blocking,
    ).toBe(false);
    expect(getMockStore().subscriptions.get(grace.guildId)).toMatchObject({
      status: "canceled",
      tier: "free",
    });
  } finally {
    provider.mockRestore();
    payer.mockRestore();
  }
});
test("expiry starts cleanup automatically and retains control when the provider is unavailable", async () => {
  const f = fixture();
  await f.track();
  f.fail();
  const grace = await requireRenewalGrace(f);
  const { provider, reconcile } = failedCancellationAtExpiry(
    f,
    grace,
    "Provider unavailable",
  );
  try {
    await expect(reconcile()).rejects.toThrow("Provider unavailable");
    expect(
      await getRenewalRecoveryRepository().getCurrent(grace.guildId),
    ).toMatchObject({
      state: "canceling",
      reason: "expired",
      endsAt: grace.endsAt,
    });
    expect(
      getMockStore().renewalRecoveryPointers.get(grace.guildId)?.blocking,
    ).toBe(true);
  } finally {
    provider.mockRestore();
  }
});
test("rejects another payer before any cancellation write", async () => {
  const f = fixture();
  await f.track();
  f.fail();
  const grace = await f.refresh();
  if (!grace) throw new Error("Expected grace");
  await expect(
    cancelRenewalRecovery({
      stripe: f.stripe,
      guildId: grace.guildId,
      payerId: "another-payer",
      now: paidEndsAt + 4001,
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(
    (await getRenewalRecoveryRepository().getCurrent(grace.guildId))?.state,
  ).toBe("grace");
});

test("billing status exposes the same verified invoice only to the original payer", async () => {
  const f = fixture();
  await f.track();
  f.fail();
  f.renewal.hosted_invoice_url = "https://invoice.stripe.com/i/owned";
  const grace = await requireRenewalGrace(f);
  const input = {
    stripe: f.stripe,
    guildId: grace.guildId,
    now: paidEndsAt + 4001,
  };
  expect(
    await getRenewalRecoveryView({ ...input, payerId: grace.payerId }),
  ).toMatchObject({
    status: "grace",
    priorTier: "basic",
    selectedTier: "basic",
    amountDue: 1000,
    paymentUrl: f.renewal.hosted_invoice_url,
    canManage: true,
  });
  const other = await getRenewalRecoveryView({
    ...input,
    payerId: "another-payer",
  });
  expect(other).toMatchObject({
    status: "grace",
    paymentUrl: null,
    canManage: false,
  });
  expect(other).not.toHaveProperty("subscriptionId");
  expect(other).not.toHaveProperty("invoiceId");
});

test("billing status hides the payment URL after cancellation starts and at expiry", async () => {
  const f = fixture();
  await f.track();
  f.fail();
  const grace = await requireRenewalGrace(f);
  const viewAtExpiry = () =>
    getRenewalRecoveryView({
      stripe: f.stripe,
      guildId: grace.guildId,
      payerId: grace.payerId,
      now: grace.endsAt,
    });
  expect(await viewAtExpiry()).toMatchObject({
    status: "reconciling",
    paymentUrl: null,
  });
  const { provider, reconcile } = failedCancellationAtExpiry(
    f,
    grace,
    "Provider unavailable",
  );
  try {
    await expect(reconcile()).rejects.toThrow();
    expect(await viewAtExpiry()).toMatchObject({
      status: "reconciling",
      paymentUrl: null,
    });
  } finally {
    provider.mockRestore();
  }
});

test("a credit-note-paid invoice cannot project active service during cancellation", async () => {
  const f = fixture();
  await f.track();
  f.fail();
  const grace = await requireRenewalGrace(f);
  const { provider, reconcile } = failedCancellationAtExpiry(
    f,
    grace,
    "Cancellation unavailable",
  );
  try {
    await expect(reconcile()).rejects.toThrow();
  } finally {
    provider.mockRestore();
  }
  const previous = { ...getMockStore().subscriptions.get(grace.guildId) };
  f.subscription.status = "active";
  f.renewal.status = "paid";
  f.renewal.amount_remaining = 0;
  f.renewal.pre_payment_credit_notes_amount = 1000;
  await reconcileSubscription(f.stripe, grace.guildId, grace.subscriptionId);
  expect(getMockStore().subscriptions.get(grace.guildId)).toEqual(previous);
});

test("an in-flight renewal payment exposes a quiet settlement state without retry or paid access", async () => {
  const f = fixture();
  await f.track();
  f.fail();
  const grace = await f.refresh();
  if (!grace) throw new Error("Expected grace");
  f.processing(true);
  expect(
    await getRenewalRecoveryView({
      stripe: f.stripe,
      guildId: grace.guildId,
      payerId: grace.payerId,
      now: paidEndsAt + 4001,
    }),
  ).toMatchObject({ status: "settlement_pending", paymentUrl: null });
  expect(
    (await getRenewalRecoveryRepository().getCurrent(grace.guildId))?.state,
  ).toBe("grace");
  f.processing(false);
  expect(
    await getRenewalRecoveryView({
      stripe: f.stripe,
      guildId: grace.guildId,
      payerId: grace.payerId,
      now: paidEndsAt + 4002,
    }),
  ).toMatchObject({ status: "grace" });
});

test("finishes old compensation while preserving newer paid service and replacing the due watch", async () => {
  const f = fixture();
  await f.track();
  f.fail();
  const original = await f.refresh();
  if (!original) throw new Error("Missing recovery");
  const item = f.subscription.items.data[0];
  const start = item.current_period_end;
  const current = {
    ...fundedInvoice,
    id: "in_paid_after_recovery",
    created: start,
    lines: {
      ...fundedInvoice.lines,
      data: fundedInvoice.lines.data.map((line) => ({
        ...line,
        invoice: "in_paid_after_recovery",
        period: { start, end: start + 2592000 },
      })),
    },
  };
  f.invoices.set(current.id, current);
  f.subscription.status = "active";
  f.subscription.latest_invoice = current.id;
  item.current_period_start = start;
  item.current_period_end = start + 2592000;
  const paid = {
    invoiceId: current.id,
    priceId: item.price.id,
    tier: "basic" as const,
    interval: "month" as const,
    periodStart: start,
    periodEnd: item.current_period_end,
  };
  const cancel = jest
    .spyOn(renewalProvider, "cancelUnpaidRenewal")
    .mockImplementation(async (input) => {
      if (input.recovery.state !== "canceling")
        throw new Error("Expected cancellation");
      await input.onReceipt({
        ...input.recovery,
        revision: "native-receipt",
        receipts: {
          ...input.recovery.receipts,
          creditNoteId: "cn_native",
          canceled: false,
          collectionRestored: true,
          collectionToRestore: [],
        },
      });
      return { kind: "superseded", paid };
    });
  try {
    await cancelRenewalRecovery({
      stripe: f.stripe,
      guildId: renewalSubscription.guildId,
      payerId: f.subscription.metadata.discord_id,
      now: start + 10,
    });
    const repo = getRenewalRecoveryRepository();
    expect(await repo.get(renewalRecoveryKey(original))).toMatchObject({
      state: "superseded",
      projection: { state: "complete" },
      replacementPaid: paid,
      receipts: { canceled: false, creditNoteId: "cn_native" },
    });
    expect(await repo.getCurrent(original.guildId)).toMatchObject({
      state: "watching",
      paid,
    });
    const saved = getMockStore().subscriptions.get(original.guildId);
    expect(saved?.status).toBe("active");
    expect(await resolveRenewalAccess(saved, start + 10)).toMatchObject({
      tier: "basic",
      expiresAt: paid.periodEnd * 1000,
    });
    await reconcileRenewalRecovery({
      stripe: f.stripe,
      guildId: original.guildId,
      now: start + 20,
    });
    expect(cancel).toHaveBeenCalledTimes(1);
  } finally {
    cancel.mockRestore();
  }
});
