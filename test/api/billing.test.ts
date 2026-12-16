/** @jest-environment node */

import {
  afterAll,
  beforeEach,
  describe,
  expect,
  jest,
  test,
} from "@jest/globals";
import {
  checkoutCompletedEvent,
  failedInvoiceEvent,
  grantBasicAccess,
  proSubscription,
  seedSubscription,
  mockRenewalTracking,
  resetWebhookState,
  restoreStripeConfig,
  setupWebhookRoutes,
} from "./billingWebhookSetup";
import * as renewalRecoveryService from "../../src/services/renewalRecoveryService";
import { getEntitlementGrantRepository } from "../../src/repositories/entitlementGrantRepository";
import { getStripeWebhookRepository } from "../../src/repositories/stripeWebhookRepository";
import { getSubscriptionRepository } from "../../src/repositories/subscriptionRepository";
import { getMockStore, resetMockStore } from "../../src/repositories/mockStore";
import { config } from "../../src/services/configService";
import type { StripeEvent } from "../../src/types/stripe";
import { captureEvent } from "../../src/services/analyticsService";
import {
  createServer,
  postWebhook,
  closeServer,
  createWebhookStripe as createStripe,
  subscriptionEvent,
  guildId,
  activeStripeSubscription,
} from "../fixtures/billingWebhook";

mockRenewalTracking();

describe("billing webhook routes", () => {
  setupWebhookRoutes();

  test("recovers a deleted subscription review after its terminal state is persisted", async () => {
    const { renewalSubscription } = await import("../fixtures/renewal");
    getMockStore().subscriptions.set(guildId, {
      ...renewalSubscription,
      guildId,
      stripeSubscriptionId: "sub_basic",
      stripeCustomerId: "cus_basic",
      status: "active",
    });
    const changeService =
      await import("../../src/services/billingChangeService");
    const observed: (string | undefined)[] = [];
    const recover = jest
      .spyOn(changeService, "reconcileBillingChangeForWebhook")
      .mockImplementation(async () => {
        observed.push((await getSubscriptionRepository().get(guildId))?.status);
      });
    const event = subscriptionEvent("canceled", "evt_terminal_review");
    const { server, baseUrl } = createServer(createStripe(event));
    try {
      expect((await postWebhook(baseUrl)).statusCode).toBe(200);
      expect(observed).toEqual(["active", "canceled"]);
    } finally {
      recover.mockRestore();
      await closeServer(server);
    }
  });

  test("reconciles a delayed Basic update to the current Pro subscription", async () => {
    const current = proSubscription();
    const { server, baseUrl } = createServer(
      createStripe(
        subscriptionEvent("active", "evt_old_basic"),
        jest.fn(async () => current),
      ),
    );
    try {
      expect((await postWebhook(baseUrl)).statusCode).toBe(200);
      expect(await getSubscriptionRepository().get(guildId)).toMatchObject({
        tier: "pro",
        status: "active",
        stripeSubscriptionId: "sub_basic",
      });
      expect(captureEvent).not.toHaveBeenCalled();
    } finally {
      await closeServer(server);
    }
  });

  test.each(["customer.subscription.deleted", "invoice.payment_failed"])(
    "ignores %s belonging to an older subscription",
    async (type) => {
      const repo = await seedSubscription("sub_new", {
        tier: "pro",
        status: "active",
        startDate: "2026-01-02",
      });
      const event =
        type === "invoice.payment_failed"
          ? failedInvoiceEvent()
          : ({
              ...subscriptionEvent("canceled", "evt_old_deleted"),
              type,
            } as StripeEvent);
      const { server, baseUrl } = createServer(
        createStripe(
          event,
          jest.fn(async (id) => ({
            ...activeStripeSubscription,
            id,
            status: id === "sub_new" ? "active" : "canceled",
          })),
        ),
      );
      try {
        expect((await postWebhook(baseUrl)).statusCode).toBe(200);
        expect(await repo.get(guildId)).toMatchObject({
          tier: "pro",
          status: "active",
          stripeSubscriptionId: "sub_new",
        });
      } finally {
        await closeServer(server);
      }
    },
  );

  test.each(["flag", "date"])(
    "persists scheduled cancellation and clears it on provider resume (%s)",
    async (shape) => {
      const periodEnd =
        activeStripeSubscription.items.data[0].current_period_end;
      const scheduled = {
        ...activeStripeSubscription,
        cancel_at_period_end: shape === "flag",
        cancel_at: shape === "date" ? periodEnd : null,
      };
      const event = subscriptionEvent("active", `evt_scheduled_${shape}`);
      const retrieve = jest.fn(async () => scheduled);
      const { server, baseUrl } = createServer(createStripe(event, retrieve));
      try {
        expect((await postWebhook(baseUrl)).statusCode).toBe(200);
        const saved = await getSubscriptionRepository().get(guildId);
        expect(saved).toMatchObject({
          tier: "basic",
          status: "active",
          cancellationAt: new Date(periodEnd * 1000).toISOString(),
        });
        expect(saved?.endDate).toBeUndefined();
        retrieve.mockResolvedValue({
          ...scheduled,
          cancel_at: null,
          cancel_at_period_end: false,
        });
        event.id = `evt_resumed_${shape}`;
        expect((await postWebhook(baseUrl)).statusCode).toBe(200);
        const resumed = await getSubscriptionRepository().get(guildId);
        expect(resumed).toMatchObject({ tier: "basic", status: "active" });
        expect(resumed?.cancellationAt).toBeUndefined();
      } finally {
        await closeServer(server);
      }
    },
  );

  test("does not mark a recovered subscription past due for a delayed failed invoice", async () => {
    const { server, baseUrl } = createServer(
      createStripe(
        failedInvoiceEvent(),
        jest.fn(async () => activeStripeSubscription),
      ),
    );
    try {
      expect((await postWebhook(baseUrl)).statusCode).toBe(200);
      expect(await getSubscriptionRepository().get(guildId)).toMatchObject({
        status: "active",
      });
    } finally {
      await closeServer(server);
    }
  });

  test("refetches after a concurrent webhook commits during a stale Stripe read", async () => {
    let releaseStale!: () => void;
    let signalStarted!: () => void;
    const staleRead = new Promise<void>((resolve) => {
      releaseStale = resolve;
    });
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const pro = proSubscription();
    let reads = 0;
    const retrieve = jest.fn(async () => {
      reads += 1;
      if (reads === 1) {
        signalStarted();
        await staleRead;
        return activeStripeSubscription;
      }
      return pro;
    });
    const first = createServer(
      createStripe(checkoutCompletedEvent("evt_concurrent_old"), retrieve),
    );
    const second = createServer(
      createStripe(checkoutCompletedEvent("evt_concurrent_new"), retrieve),
    );
    try {
      const pending = postWebhook(first.baseUrl);
      await started;
      expect((await postWebhook(second.baseUrl)).statusCode).toBe(200);
      releaseStale();
      expect((await pending).statusCode).toBe(200);
      expect(await getSubscriptionRepository().get(guildId)).toMatchObject({
        tier: "pro",
        status: "active",
      });
    } finally {
      releaseStale();
      await closeServer(first.server);
      await closeServer(second.server);
    }
  });

  test("accepts a newer subscription after cancellation and ignores the old active event", async () => {
    const repo = await seedSubscription("sub_old", {
      tier: "free",
      status: "canceled",
      startDate: "2026-01-01",
    });
    const current = {
      ...activeStripeSubscription,
      created: activeStripeSubscription.created + 100,
    };
    const retrieve = jest.fn(async (id) =>
      id === "sub_old"
        ? {
            ...activeStripeSubscription,
            id,
            status: "canceled",
          }
        : current,
    );
    const first = createServer(
      createStripe(subscriptionEvent("active", "evt_new"), retrieve),
    );
    try {
      expect((await postWebhook(first.baseUrl)).statusCode).toBe(200);
      expect(await repo.get(guildId)).toMatchObject({
        stripeSubscriptionId: "sub_basic",
        status: "active",
      });
    } finally {
      await closeServer(first.server);
    }
    const stale = subscriptionEvent("active", "evt_old_active");
    stale.data.object = {
      ...activeStripeSubscription,
      id: "sub_old",
    } as StripeEvent["data"]["object"];
    const second = createServer(createStripe(stale, retrieve));
    try {
      expect((await postWebhook(second.baseUrl)).statusCode).toBe(200);
      expect(await repo.get(guildId)).toMatchObject({
        stripeSubscriptionId: "sub_basic",
        status: "active",
      });
    } finally {
      await closeServer(second.server);
    }
  });

  test("does not revoke a comp grant for a rejected competing subscription", async () => {
    const repo = await seedSubscription("sub_current", {
      tier: "free",
      status: "incomplete",
      startDate: "2026-01-01",
    });
    const grant = await grantBasicAccess();
    const { server, baseUrl } = createServer(
      createStripe(
        subscriptionEvent("active", "evt_competing"),
        jest.fn(async (id) => ({
          ...activeStripeSubscription,
          id,
          status: id === "sub_current" ? "incomplete" : "active",
        })),
      ),
    );
    try {
      expect((await postWebhook(baseUrl)).statusCode).toBe(200);
      expect(await repo.get(guildId)).toMatchObject({
        stripeSubscriptionId: "sub_current",
      });
      expect(
        (await getEntitlementGrantRepository().get(grant.grantId))?.status,
      ).toBe("active");
    } finally {
      await closeServer(server);
    }
  });

  test("does not resurrect an older duplicate after the current subscription is canceled", async () => {
    const repo = await seedSubscription("sub_newer", {
      tier: "free",
      status: "canceled",
      startDate: "2026-01-02",
    });
    const { server, baseUrl } = createServer(
      createStripe(
        subscriptionEvent("active", "evt_older_duplicate"),
        jest.fn(async (id) => ({
          ...activeStripeSubscription,
          id,
          status: id === "sub_newer" ? "canceled" : "active",
          created:
            activeStripeSubscription.created + (id === "sub_newer" ? 100 : 0),
        })),
      ),
    );
    try {
      expect((await postWebhook(baseUrl)).statusCode).toBe(200);
      expect(await repo.get(guildId)).toMatchObject({
        stripeSubscriptionId: "sub_newer",
        status: "canceled",
        tier: "free",
      });
    } finally {
      await closeServer(server);
    }
  });

  test("returns a retryable failure without revoking comp when every conditional write conflicts", async () => {
    const grant = await grantBasicAccess();
    const compareAndWrite = jest
      .spyOn(getSubscriptionRepository(), "compareAndWrite")
      .mockResolvedValue(false);
    const log = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const { server, baseUrl } = createServer(
      createStripe(subscriptionEvent("active", "evt_conflict")),
    );
    try {
      expect((await postWebhook(baseUrl)).statusCode).toBe(500);
      expect(
        (await getSubscriptionRepository().get(guildId))?.stripeSubscriptionId,
      ).toBeUndefined();
      expect(
        (await getEntitlementGrantRepository().get(grant.grantId))?.status,
      ).toBe("active");
      expect(
        await getStripeWebhookRepository().get("evt_conflict"),
      ).toMatchObject({
        state: "processing",
        admission: { status: "failed" },
      });
    } finally {
      compareAndWrite.mockRestore();
      log.mockRestore();
      await closeServer(server);
    }
  });

  test("rejects mismatched current Stripe metadata without adopting the subscription", async () => {
    const log = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const { server, baseUrl } = createServer(
      createStripe(
        subscriptionEvent("active", "evt_wrong_guild"),
        jest.fn(async () => ({
          ...activeStripeSubscription,
          metadata: { guild_id: "another-guild" },
        })),
      ),
    );
    try {
      expect((await postWebhook(baseUrl)).statusCode).toBe(500);
      expect(
        (await getSubscriptionRepository().get(guildId))?.stripeSubscriptionId,
      ).toBeUndefined();
      expect(
        await getStripeWebhookRepository().get("evt_wrong_guild"),
      ).toMatchObject({ state: "processing", admission: { status: "failed" } });
    } finally {
      log.mockRestore();
      await closeServer(server);
    }
  });

  test.each([
    {
      name: "does not auto-revoke a comp grant from a failed invoice",
      event: failedInvoiceEvent,
    },
    {
      name: "does not auto-revoke a comp grant from an incomplete subscription",
      event: () => subscriptionEvent("incomplete", "evt_incomplete"),
    },
  ])("$name", async ({ event }) => {
    const grant = await grantBasicAccess();
    const { server, baseUrl } = createServer(createStripe(event()));
    try {
      const response = await postWebhook(baseUrl);

      expect(response.statusCode).toBe(200);
      expect(
        (await getEntitlementGrantRepository().get(grant.grantId))?.status,
      ).toBe("active");
    } finally {
      await closeServer(server);
    }
  });

  test("auto-revokes a comp grant from an active same-tier subscription", async () => {
    const grant = await grantBasicAccess();
    const { server, baseUrl } = createServer(
      createStripe(subscriptionEvent("active", "evt_active")),
    );
    try {
      const response = await postWebhook(baseUrl);

      expect(response.statusCode).toBe(200);
      expect(
        (await getEntitlementGrantRepository().get(grant.grantId))?.status,
      ).toBe("revoked");
      expect(
        await getStripeWebhookRepository().get("evt_active"),
      ).toBeDefined();
    } finally {
      await closeServer(server);
    }
  });

  test("claims duplicate webhooks before running handler side effects", async () => {
    const grant = await grantBasicAccess();
    const retrieve = jest.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return activeStripeSubscription;
    });
    const { server, baseUrl } = createServer(
      createStripe(checkoutCompletedEvent("evt_checkout_concurrent"), retrieve),
    );
    try {
      const responses = await Promise.all([
        postWebhook(baseUrl),
        postWebhook(baseUrl),
      ]);

      expect(responses.map((response) => response.statusCode)).toEqual([
        200, 503,
      ]);
      expect(retrieve).toHaveBeenCalledTimes(1);
      expect(
        (await getEntitlementGrantRepository().get(grant.grantId))?.status,
      ).toBe("revoked");
      expect(
        await getStripeWebhookRepository().get("evt_checkout_concurrent"),
      ).toBeDefined();
    } finally {
      await closeServer(server);
    }
  });

  test("does not record webhook idempotency before a failed handler completes", async () => {
    const retrieve = jest.fn(async () => {
      throw new Error("subscription lookup failed");
    });
    const consoleError = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const { server, baseUrl } = createServer(
      createStripe(
        checkoutCompletedEvent(
          "evt_checkout_failed",
          "cs_failed",
          "sub_missing",
        ),
        retrieve,
      ),
    );
    try {
      const response = await postWebhook(baseUrl);

      expect(response.statusCode).toBe(500);
      expect(
        await getStripeWebhookRepository().get("evt_checkout_failed"),
      ).toMatchObject({ state: "processing", admission: { status: "failed" } });
    } finally {
      consoleError.mockRestore();
      await closeServer(server);
    }
  });
});

describe("initial purchase webhook recovery", () => {
  beforeEach(resetWebhookState);
  afterAll(restoreStripeConfig);
  test("a legacy processing claim stays unproven after lease expiry", async () => {
    const event = subscriptionEvent("active", "evt_crashed");
    await getStripeWebhookRepository().tryCreate({
      eventId: event.id,
      receivedAt: new Date().toISOString(),
      expiresAt: Math.floor(Date.now() / 1000) + 86400,
      ...{
        state: "processing",
        leaseToken: "dead-worker",
        leaseUntil: Date.now() - 1,
      },
    });
    const { server, baseUrl } = createServer(createStripe(event));
    try {
      expect((await postWebhook(baseUrl)).statusCode).toBe(503);
      expect(
        (await getSubscriptionRepository().get(guildId))?.stripeSubscriptionId,
      ).toBeUndefined();
      expect(await getStripeWebhookRepository().get(event.id)).toMatchObject({
        state: "processing",
      });
      expect(
        (await getStripeWebhookRepository().get(event.id))?.birth,
      ).toBeUndefined();
      expect(
        (await getStripeWebhookRepository().get(event.id))?.expiresAt,
      ).toBeUndefined();
    } finally {
      await closeServer(server);
    }
  });

  test("records competing nonterminal subscriptions durably without replacing the accepted pointer", async () => {
    const current = {
      ...activeStripeSubscription,
      id: "sub_accepted",
      created: 100,
    };
    await seedSubscription(current.id, {
      tier: "basic",
      status: "active",
      startDate: "2026-01-01",
    });
    const incoming = {
      ...activeStripeSubscription,
      id: "sub_duplicate",
      created: 101,
    };
    const event = {
      ...subscriptionEvent("active", "evt_duplicate_durable"),
      data: { object: incoming },
    } as unknown as StripeEvent;
    const retrieve = jest.fn(async (id: string) =>
      id === current.id ? current : incoming,
    );
    const { server, baseUrl } = createServer(createStripe(event, retrieve));
    try {
      expect((await postWebhook(baseUrl)).statusCode).toBe(200);
      expect(
        (await getSubscriptionRepository().get(guildId))?.stripeSubscriptionId,
      ).toBe(current.id);
      const { getMockStore } = await import("../../src/repositories/mockStore");
      expect(getMockStore().purchaseIncidents.size).toBe(1);
    } finally {
      await closeServer(server);
    }
  });

  test("an expired webhook releases only its matching provider-confirmed attempt", async () => {
    const { getMockStore } = await import("../../src/repositories/mockStore");
    const attempt = {
      guildId,
      attemptId: "attempt_expire",
      revision: "r1",
      payerId: "payer",
      mode: "test" as const,
      fingerprint: "fp",
      createdAt: Date.now(),
      state: "open" as const,
      checkout: {},
      customerId: "cus_first",
      sessionId: "cs_first",
    };
    getMockStore().purchaseAttempts.set(guildId, attempt);
    const session = {
      id: "cs_first",
      status: "expired",
      subscription: null,
      customer: "cus_first",
      livemode: false,
      metadata: { guild_id: guildId, purchase_attempt_id: "attempt_expire" },
    };
    const event = {
      id: "evt_expired",
      type: "checkout.session.expired",
      data: { object: session },
    } as unknown as StripeEvent;
    const client = createStripe(event);
    Object.assign(client, {
      checkout: { sessions: { retrieve: jest.fn(async () => session) } },
    });
    const { server, baseUrl } = createServer(client);
    try {
      expect((await postWebhook(baseUrl)).statusCode).toBe(200);
      expect(getMockStore().purchaseAttempts.get(guildId)?.state).toBe(
        "expired",
      );
    } finally {
      await closeServer(server);
    }
  });

  test("invoice-first duplicate survives a crash after incident persistence without losing payment evidence", async () => {
    const { getMockStore } = await import("../../src/repositories/mockStore");
    const accepted = { ...activeStripeSubscription, id: "sub_canonical" };
    const duplicate = { ...activeStripeSubscription, id: "sub_duplicate_paid" };
    await seedSubscription(accepted.id, {
      tier: "basic",
      status: "active",
      startDate: "2026-01-01",
    });
    const event = {
      id: "evt_invoice_first",
      type: "invoice.payment_succeeded",
      data: {
        object: {
          id: "in_paid_duplicate",
          amount_paid: 500,
          currency: "usd",
          status: "paid",
          created: 100,
          customer: "cus_duplicate",
          metadata: { guild_id: guildId },
          parent: {
            subscription_details: {
              subscription: duplicate.id,
              metadata: { guild_id: guildId },
            },
          },
        },
      },
    } as unknown as StripeEvent;
    const client = createStripe(
      event,
      jest.fn(async (id: string) =>
        id === accepted.id ? accepted : duplicate,
      ),
    );
    const { server, baseUrl } = createServer(client);
    try {
      expect((await postWebhook(baseUrl)).statusCode).toBe(200);
      expect(getMockStore().purchaseIncidents.size).toBe(1);
      expect(
        getMockStore().paymentTransactions.get("in_paid_duplicate")
          ?.subscriptionID,
      ).toBe(duplicate.id);
      const receipt = getMockStore().stripeWebhookEvents.get(event.id)!;
      getMockStore().stripeWebhookEvents.set(event.id, {
        ...receipt,
        state: "processing",
        leaseToken: "crashed_after_effects",
        leaseUntil: Date.now() - 1,
      });
      expect((await postWebhook(baseUrl)).statusCode).toBe(503);
      expect(getMockStore().purchaseIncidents.size).toBe(1);
      expect(getMockStore().paymentTransactions.size).toBe(1);
      expect(
        (await getSubscriptionRepository().get(guildId))?.stripeSubscriptionId,
      ).toBe(accepted.id);
      expect(getMockStore().purchaseAttempts.get(guildId)?.state).toBe(
        "needs_review",
      );
      expect((await getStripeWebhookRepository().get(event.id))?.state).toBe(
        "processing",
      );
    } finally {
      await closeServer(server);
    }
  });
});

test("does not acknowledge a failed renewal webhook when durable recovery cannot be saved", async () => {
  const previous = {
    mock: config.mock.enabled,
    enabled: config.stripe.renewalGraceEnabled,
  };
  config.mock.enabled = true;
  config.stripe.renewalGraceEnabled = true;
  config.stripe.webhookSecret = "whsec_test";
  resetMockStore();
  const refresh = jest
    .spyOn(renewalRecoveryService, "refreshRenewalRecovery")
    .mockRejectedValue(new Error("Recovery storage unavailable"));
  const event = failedInvoiceEvent();
  const { server, baseUrl } = createServer(createStripe(event));
  try {
    expect((await postWebhook(baseUrl)).statusCode).toBe(500);
    expect(refresh).toHaveBeenCalled();
    expect((await getStripeWebhookRepository().get(event.id))?.state).not.toBe(
      "completed",
    );
  } finally {
    await closeServer(server);
    refresh.mockRestore();
    config.mock.enabled = previous.mock;
    restoreStripeConfig();
    config.stripe.renewalGraceEnabled = previous.enabled;
  }
});

test("normal paid webhook acknowledgement waits for durable renewal coverage", async () => {
  resetMockStore();
  config.mock.enabled = true;
  config.stripe.webhookSecret = "whsec_test";
  const event = subscriptionEvent("active", "evt_paid_coverage_failure");
  const tracking = jest
    .mocked(renewalRecoveryService.trackPaidRenewalPeriod)
    .mockRejectedValueOnce(new Error("Coverage registration unavailable"));
  const { server, baseUrl } = createServer(createStripe(event));
  try {
    expect((await postWebhook(baseUrl)).statusCode).toBe(500);
    expect(tracking).toHaveBeenCalled();
    expect((await getStripeWebhookRepository().get(event.id))?.state).not.toBe(
      "completed",
    );
  } finally {
    await closeServer(server);
    restoreStripeConfig();
  }
});
