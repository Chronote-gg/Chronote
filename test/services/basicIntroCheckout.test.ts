/** @jest-environment node */
import {
  mockLostIntroCheckoutResponse,
  monthlyIntroPlans as plans,
  monthlyIntroRequest,
  otherPromotionRequest,
  setUpIntroCampaign,
  tearDownIntroCheckout,
  useIntroOfferLedger,
} from "../fixtures/basicIntroOfferHarness";
import { getOfferUsageRepository } from "../../src/repositories/offerUsageRepository";
import { getPublicPricingSnapshot } from "../../src/services/publicPricingService";
import { config } from "../../src/services/configService";
import { captureEvent } from "../../src/services/analyticsService";
import {
  getBasicIntroOffer,
  getGuildBasicIntroOffer,
} from "../../src/services/basicIntroOfferService";
import { createCheckoutSession } from "../../src/services/billingService";
import { getMockStore } from "../../src/repositories/mockStore";
import { createManualEntitlementGrant } from "../../src/services/entitlementService";
import {
  introNow,
  introSettings as settings,
  introPurchaseFixture as purchaseFixture,
} from "../fixtures/introOfferPurchase";

useIntroOfferLedger();

describe("authoritative initial-purchase offer", () => {
  beforeEach(() => setUpIntroCampaign({ clearMocks: true }));
  afterEach(tearDownIntroCheckout);

  test("introductory Checkout reserves the server offer before provider purchase writes", async () => {
    const { request, stripe } = purchaseFixture();
    stripe.checkout.sessions.create.mockImplementationOnce(async () => {
      const attempt = getMockStore().purchaseAttempts.get(request.guildId);
      expect(
        await getOfferUsageRepository().get(
          request.guildId,
          "basic_intro_v1",
          "test",
        ),
      ).toMatchObject({
        state: "reserved",
        operationId: attempt?.attemptId,
        terms: { priceId: "price_basic", couponId: "coupon_intro" },
      });
      return {
        id: "cs_intro",
        status: "open",
        url: "https://checkout.stripe.com/intro",
        livemode: false,
        customer: "cus_intro",
        metadata: {
          guild_id: request.guildId,
          purchase_attempt_id: attempt?.attemptId,
        },
      };
    });
    await expect(
      createCheckoutSession(monthlyIntroRequest(request)),
    ).resolves.toContain("checkout.stripe.com");
    expect(
      await getOfferUsageRepository().get(
        request.guildId,
        "basic_annual_intro_v1",
        "test",
      ),
    ).toBeUndefined();
  });

  test("unknown introductory provider outcome retains the durable reservation", async () => {
    const { request, stripe } = purchaseFixture();
    mockLostIntroCheckoutResponse(stripe);
    await expect(
      createCheckoutSession(monthlyIntroRequest(request)),
    ).rejects.toThrow("lost response");
    jest.setSystemTime(new Date(Date.now() + 35 * 60000));
    await expect(
      createCheckoutSession({ ...request, expectedOffer: "none" }),
    ).rejects.toMatchObject({ cause: { reason: "purchase_needs_review" } });
    expect(
      await getOfferUsageRepository().get(
        request.guildId,
        "basic_intro_v1",
        "test",
      ),
    ).toMatchObject({ state: "reserved" });
  });

  test("verified expired introductory checkout releases use before a replacement purchase", async () => {
    const { request, stripe } = purchaseFixture();
    await createCheckoutSession({
      ...request,
      expectedOffer: "basic_intro_v1",
    });
    const prior = getMockStore().purchaseAttempts.get(request.guildId)!;
    const native = await stripe.checkout.sessions.retrieve();
    stripe.checkout.sessions.retrieve.mockResolvedValueOnce({
      ...native,
      status: "expired",
    });
    await createCheckoutSession({
      ...request,
      expectedOffer: "basic_intro_v1",
    });
    const replacement = getMockStore().purchaseAttempts.get(request.guildId)!;
    expect(replacement.attemptId).not.toBe(prior.attemptId);
    expect(
      await getOfferUsageRepository().get(
        request.guildId,
        "basic_intro_v1",
        "test",
      ),
    ).toMatchObject({ state: "reserved", operationId: replacement.attemptId });
  });

  test("an expired Checkout response releases only the verified session reservation", async () => {
    const { request, stripe } = purchaseFixture();
    stripe.checkout.sessions.create.mockImplementationOnce(async () => ({
      id: "cs_intro",
      status: "expired",
      url: "",
      livemode: false,
      customer: "cus_intro",
      metadata: {
        guild_id: request.guildId,
        purchase_attempt_id: getMockStore().purchaseAttempts.get(
          request.guildId,
        )?.attemptId,
      },
    }));
    await expect(
      createCheckoutSession(monthlyIntroRequest(request)),
    ).rejects.toMatchObject({ cause: { reason: "purchase_expired" } });
    expect(
      await getOfferUsageRepository().get(
        request.guildId,
        "basic_intro_v1",
        "test",
      ),
    ).toMatchObject({
      state: "unused",
      released: { resourceId: "cs_intro", reason: "checkout_expired" },
    });
  });

  test("a new comp grant preserves the same payer's reusable frozen offer", async () => {
    const { request, stripe } = purchaseFixture();
    await createCheckoutSession({
      ...request,
      expectedOffer: "basic_intro_v1",
    });
    await createManualEntitlementGrant({
      guildId: request.guildId,
      tier: "basic",
      createdBy: "admin",
    });
    expect(
      await getGuildBasicIntroOffer({
        stripe: request.stripe,
        guildId: request.guildId,
        payerId: "payer",
      }),
    ).toMatchObject({ status: "available", id: "basic_intro_v1" });
    await expect(
      createCheckoutSession(monthlyIntroRequest(request)),
    ).resolves.toContain("checkout.stripe.com");
    expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
    expect(
      await getGuildBasicIntroOffer({
        stripe: request.stripe,
        guildId: request.guildId,
        payerId: "other",
      }),
    ).toMatchObject({ status: "available", id: "basic_intro_v1" });
    expect(
      await getGuildBasicIntroOffer({
        stripe: request.stripe,
        guildId: request.guildId,
        payerId: "payer",
        interval: "year",
      }),
    ).toEqual({ status: "inactive" });
  });
  test("Checkout revalidates provider terms even while public pricing stays cached", async () => {
    const { request, coupon, stripe } = purchaseFixture();
    expect(
      (await getPublicPricingSnapshot(request.stripe)).introOffer.status,
    ).toBe("available");
    coupon.valid = false;
    expect(
      (await getPublicPricingSnapshot(request.stripe)).introOffer.status,
    ).toBe("available");
    await expect(
      createCheckoutSession(monthlyIntroRequest(request)),
    ).rejects.toMatchObject({ reason: "offer_unavailable" });
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
    expect(stripe.customers.create).not.toHaveBeenCalled();
  });

  test.each([29, 35, 59])(
    "stale unknown introductory checkout is classified before a fresh-page quote at %i minutes",
    async (minutes) => {
      const { request, stripe } = purchaseFixture();
      mockLostIntroCheckoutResponse(stripe);
      await expect(
        createCheckoutSession(monthlyIntroRequest(request)),
      ).rejects.toThrow("lost response");
      jest.setSystemTime(new Date(Date.now() + minutes * 60000));
      expect(
        await getGuildBasicIntroOffer({
          stripe: request.stripe,
          guildId: request.guildId,
          payerId: "payer",
        }),
      ).toEqual({ status: "unavailable" });
      await expect(
        createCheckoutSession({ ...request, expectedOffer: "none" }),
      ).rejects.toMatchObject({
        cause: { reason: "purchase_needs_review" },
        message: expect.stringContaining("needs review"),
      });
      expect(getMockStore().purchaseAttempts.get(request.guildId)?.state).toBe(
        "needs_review",
      );
      expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
      expect(stripe.customers.create).toHaveBeenCalledTimes(1);
    },
  );

  test("eligible Free purchase freezes native coupon and cohort, preserving promotion analytics meaning", async () => {
    const { request } = purchaseFixture();
    await expect(
      createCheckoutSession(monthlyIntroRequest(request)),
    ).resolves.toContain("checkout.stripe.com");
    expect(
      getMockStore().purchaseAttempts.get(request.guildId)?.checkout,
    ).toMatchObject({
      discounts: [{ coupon: "coupon_intro" }],
      allow_promotion_codes: undefined,
      metadata: { intro_offer_id: "basic_intro_v1" },
      subscription_data: { metadata: { intro_offer_id: "basic_intro_v1" } },
    });
    expect(
      getMockStore().purchaseAttempts.get(request.guildId)?.checkout.metadata
        ?.promo_code,
    ).toBeUndefined();
    expect(captureEvent).toHaveBeenCalledWith(
      "billing_checkout_created",
      expect.objectContaining({
        properties: expect.objectContaining({
          promo_present: false,
          offer: "basic_intro_v1",
        }),
      }),
    );
  });
  test("saved code preserves return and analytics intent while only the intro coupon is redeemed", async () => {
    const { request } = purchaseFixture();
    const input = {
      ...request,
      expectedOffer: "basic_intro_v1" as const,
      offerChoice: "automatic" as const,
      savedPromotionCode: "SAVE20",
      tier: "basic" as const,
      interval: "month" as const,
      source: "discord_limit" as const,
      limitType: "weekly_recording" as const,
      limitSurface: "manual_start" as const,
    };
    await createCheckoutSession(input);
    const checkout = getMockStore().purchaseAttempts.get(
      request.guildId,
    )?.checkout;
    expect(checkout).toMatchObject({
      discounts: [{ coupon: "coupon_intro" }],
      metadata: { purchase_promo_present: "true" },
    });
    expect(checkout?.metadata?.promo_code).toBeUndefined();
    for (const link of [checkout?.success_url, checkout?.cancel_url]) {
      const url = new URL(link!);
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        promo: "SAVE20",
        offerChoice: "automatic",
        plan: "basic",
        interval: "month",
        source: "discord_limit",
        limitType: "weekly_recording",
        limitSurface: "manual_start",
      });
    }
    expect(captureEvent).toHaveBeenCalledWith(
      "billing_checkout_created",
      expect.objectContaining({
        properties: expect.objectContaining({ promo_present: true }),
      }),
    );
    await createCheckoutSession(input);
    expect(
      getMockStore().purchaseAttempts.get(request.guildId)?.checkout,
    ).toEqual(checkout);
  });

  test.each([
    "manual_comp",
    "forced",
    "legacy",
    "canceled",
    "customer_pointer",
  ])(
    "%s preserves offer eligibility while purchase ownership remains enforced",
    async (kind) => {
      const { request } = purchaseFixture();
      if (kind === "manual_comp")
        await createManualEntitlementGrant({
          guildId: request.guildId,
          tier: "basic",
          createdBy: "admin",
        });
      else if (kind === "forced") config.subscription.forceTier = "basic";
      else
        getMockStore().subscriptions.set(request.guildId, {
          guildId: request.guildId,
          subscriptionType: "legacy",
          tier: "free",
          status: kind === "canceled" ? "canceled" : "free",
          startDate: "2026-01-01",
          ...(kind === "customer_pointer"
            ? { stripeCustomerId: "cus_old" }
            : {}),
        });
      if (kind === "forced" || kind === "customer_pointer") {
        await expect(
          createCheckoutSession({
            ...request,
            expectedOffer: "basic_intro_v1",
          }),
        ).rejects.toThrow();
        expect(getMockStore().purchaseAttempts.size).toBe(0);
      } else {
        await createCheckoutSession({
          ...request,
          expectedOffer: "basic_intro_v1",
        });
        expect(
          getMockStore().purchaseAttempts.get(request.guildId)?.checkout
            .discounts,
        ).toEqual([{ coupon: "coupon_intro" }]);
      }
    },
  );

  test.each(["price_annual", "price_pro"])(
    "%s remains a regular purchase",
    async (priceId) => {
      const { request } = purchaseFixture();
      await createCheckoutSession({ ...request, priceId });
      expect(
        getMockStore().purchaseAttempts.get(request.guildId)?.checkout
          .discounts,
      ).toBeUndefined();
    },
  );

  test("unverified configured sale blocks relevant Basic purchase rather than charging regular price", async () => {
    const { request, coupon } = purchaseFixture();
    coupon.percent_off = 39;
    await expect(createCheckoutSession(request)).rejects.toThrow("unavailable");
    expect(getMockStore().purchaseAttempts.size).toBe(0);
  });

  test("automatic offer plus manual promotion requires explicit choice", async () => {
    const { request } = purchaseFixture();
    await expect(
      createCheckoutSession({
        ...request,
        promotionCodeId: "promo_other",
        promotionCode: "OTHER",
      }),
    ).rejects.toThrow("Choose");
    expect(getMockStore().purchaseAttempts.size).toBe(0);
    await createCheckoutSession(otherPromotionRequest(request));
    expect(
      getMockStore().purchaseAttempts.get(request.guildId)?.checkout,
    ).toMatchObject({
      discounts: [{ promotion_code: "promo_other" }],
      metadata: { purchase_offer_choice: "promotion", promo_code: "OTHER" },
    });
  });

  test("stale expected regular terms reject newly available automatic offer", async () => {
    const { request } = purchaseFixture();
    await expect(
      createCheckoutSession({ ...request, expectedOffer: "none" }),
    ).rejects.toThrow("changed");
    expect(getMockStore().purchaseAttempts.size).toBe(0);
  });

  test("lost-response retry replays frozen request after cutoff or config rotation", async () => {
    const { request, stripe } = purchaseFixture();
    jest.setSystemTime(Date.parse(settings.enrollmentEndsAt) - 1000);
    mockLostIntroCheckoutResponse(stripe);
    await expect(createCheckoutSession(request)).rejects.toThrow(
      "lost response",
    );
    const frozen = structuredClone(
      getMockStore().purchaseAttempts.get(request.guildId)?.checkout,
    );
    expect(frozen?.discounts).toEqual([{ coupon: "coupon_intro" }]);
    jest.setSystemTime(Date.parse(settings.enrollmentEndsAt) + 1000);
    Object.assign(config.stripe.basicIntroOffer, {
      couponId: "coupon_rotated",
    });
    await createCheckoutSession({
      ...request,
      analyticsAllowed: false,
      source: "discord_limit",
      limitType: "weekly_recording",
      limitSurface: "manual_start",
    });
    expect(
      getMockStore().purchaseAttempts.get(request.guildId)?.checkout,
    ).toEqual(frozen);
    expect(
      getMockStore().purchaseAttempts.get(request.guildId)?.analyticsOptOut,
    ).toBe(true);
    expect(stripe.checkout.sessions.create.mock.calls[1]).toEqual(
      stripe.checkout.sessions.create.mock.calls[0],
    );
  });

  test("new reservation at the cutoff cannot obtain the coupon", async () => {
    const { request } = purchaseFixture();
    jest.setSystemTime(Date.parse(settings.enrollmentEndsAt));
    await expect(
      createCheckoutSession(monthlyIntroRequest(request)),
    ).rejects.toThrow("changed");
    expect(getMockStore().purchaseAttempts.size).toBe(0);
    await createCheckoutSession(request);
    expect(
      getMockStore().purchaseAttempts.get(request.guildId)?.checkout.discounts,
    ).toBeUndefined();
  });

  test("a preparing introductory attempt still refuses another payer and a competing promotion", async () => {
    const { request } = purchaseFixture();
    await createCheckoutSession(request);
    const stored = getMockStore().purchaseAttempts.get(request.guildId)!;
    Object.assign(stored, { state: "preparing", sessionId: undefined });
    const attempt = structuredClone(stored);
    await expect(
      createCheckoutSession({ ...request, user: { id: "other" } }),
    ).rejects.toThrow("already in progress");
    await expect(
      createCheckoutSession({
        ...request,
        promotionCodeId: "promo_other",
        offerChoice: "promotion",
      }),
    ).rejects.toThrow();
    expect(getMockStore().purchaseAttempts.get(request.guildId)).toEqual(
      attempt,
    );
  });
});

describe("per-offer history authorization", () => {
  beforeEach(() => setUpIntroCampaign());
  afterEach(() => {
    jest.useRealTimers();
  });
  test("rollout off keeps configured offers inactive", async () => {
    const f = purchaseFixture();
    config.stripe.introOfferLedgerEnabled = false;
    expect(
      await getBasicIntroOffer({
        stripe: f.request.stripe,
        plans,
        now: introNow,
      }),
    ).toEqual({ status: "inactive" });
    expect(
      await getGuildBasicIntroOffer({
        stripe: f.request.stripe,
        guildId: f.request.guildId,
      }),
    ).toEqual({ status: "inactive" });
    await expect(
      createCheckoutSession({ ...f.request, expectedOffer: "basic_intro_v1" }),
    ).rejects.toMatchObject({ reason: "offer_changed_terms" });
    expect(f.stripe.customers.create).not.toHaveBeenCalled();
  });
  test("missing history cannot silently charge regular price for automatic Basic", async () => {
    const f = purchaseFixture();
    getMockStore().historicalOfferImports.clear();
    expect(
      await getGuildBasicIntroOffer({
        stripe: f.request.stripe,
        guildId: f.request.guildId,
      }),
    ).toEqual({ status: "unavailable" });
    await expect(createCheckoutSession(f.request)).rejects.toMatchObject({
      reason: "offer_unavailable",
    });
    expect(f.stripe.customers.create).not.toHaveBeenCalled();
    expect(f.stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });
  test.each(["coverage", "boundary"])(
    "changing %s before reservation prevents all provider writes",
    async (which) => {
      const f = purchaseFixture();
      const repository =
        await import("../../src/repositories/purchaseAttemptRepository");
      const real = repository.getPurchaseRepository();
      const spy = jest
        .spyOn(repository, "getPurchaseRepository")
        .mockReturnValue({
          ...real,
          compareAndWrite: async (...args) => {
            if (which === "coverage")
              getMockStore().historicalOfferImports.clear();
            else getMockStore().historyWriterBoundaries.clear();
            return real.compareAndWrite(...args);
          },
        });
      try {
        await expect(createCheckoutSession(f.request)).rejects.toMatchObject({
          reason: "offer_unavailable",
        });
      } finally {
        spy.mockRestore();
      }
      expect(getMockStore().purchaseAttempts.size).toBe(0);
      expect(getMockStore().offerUsages.size).toBe(0);
      expect(f.stripe.customers.create).not.toHaveBeenCalled();
      expect(f.stripe.checkout.sessions.create).not.toHaveBeenCalled();
    },
  );
  test("a completed regular purchase and changed payer preserve unused offer", async () => {
    const f = purchaseFixture();
    getMockStore().purchaseAttempts.set(f.request.guildId, {
      guildId: f.request.guildId,
      attemptId: "old-regular",
      revision: "r",
      payerId: "other",
      mode: "test",
      fingerprint: "f",
      createdAt: 100,
      state: "completed",
      checkout: {},
      customerId: "old",
      subscriptionId: "old",
    });
    expect(
      await getGuildBasicIntroOffer({
        stripe: f.request.stripe,
        guildId: f.request.guildId,
        payerId: "payer",
        plans,
      }),
    ).toMatchObject({ status: "available", id: "basic_intro_v1" });
  });
});

test("frozen introductory checkout without its reservation cannot resume provider work", async () => {
  setUpIntroCampaign();
  const f = purchaseFixture();
  try {
    await createCheckoutSession(f.request);
    getMockStore().offerUsages.clear();
    await expect(createCheckoutSession(f.request)).rejects.toMatchObject({
      reason: "offer_unavailable",
    });
    expect(f.stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});
