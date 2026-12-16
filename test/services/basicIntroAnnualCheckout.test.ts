/** @jest-environment node */
import {
  mockLostIntroCheckoutResponse,
  emptyIntroSettings as empty,
  monthlyIntroPlans as plans,
  setUpIntroCampaign,
  useIntroOfferLedger,
} from "../fixtures/basicIntroOfferHarness";
import { config } from "../../src/services/configService";
import type { PaidPlan } from "../../src/types/pricing";
import { captureEvent } from "../../src/services/analyticsService";
import {
  getBasicIntroOffer,
  getGuildBasicIntroOffer,
} from "../../src/services/basicIntroOfferService";
import { createCheckoutSession } from "../../src/services/billingService";
import { getMockStore } from "../../src/repositories/mockStore";
import {
  introNow as now,
  introPurchaseFixture as purchaseFixture,
} from "../fixtures/introOfferPurchase";

useIntroOfferLedger();

describe("annual first-year offer", () => {
  function annualFixture() {
    const base = purchaseFixture();
    const price = {
      ...base.price,
      id: "price_annual",
      unit_amount: 10000,
      lookup_key: config.stripe.lookupKeys.basicAnnual,
      recurring: {
        interval: "year",
        interval_count: 1,
        usage_type: "licensed",
      },
    };
    const coupon = {
      ...base.coupon,
      id: "coupon_annual",
      duration: "once",
      duration_in_months: null,
    };
    coupon.redeem_by = null;
    base.coupon.redeem_by = null;
    base.stripe.prices.retrieve.mockImplementation(async (id) =>
      id === price.id ? price : base.price,
    );
    base.stripe.prices.list.mockResolvedValue({ data: [base.price, price] });
    base.stripe.coupons.retrieve.mockImplementation(async (id) =>
      id === coupon.id ? coupon : base.coupon,
    );
    return {
      ...base,
      price,
      coupon,
      request: { ...base.request, priceId: price.id },
      plans: [
        ...plans,
        {
          tier: "basic",
          interval: "year",
          priceId: price.id,
          unitAmount: 10000,
          currency: "usd",
        },
      ] satisfies PaidPlan[],
    };
  }
  beforeEach(() =>
    setUpIntroCampaign({
      settings: { annualCouponId: "coupon_annual", enrollmentEndsAt: "" },
    }),
  );
  afterEach(() => {
    jest.useRealTimers();
    Object.assign(config.stripe.basicIntroOffer, { annualCouponId: "" });
  });
  test("each new server qualifies even when its payer already paid for another server", async () => {
    const f = annualFixture();
    const customer = { id: "cus_intro", metadata: { discord_id: "payer" } };
    f.stripe.customers.list.mockResolvedValue({
      data: [customer],
      has_more: false,
    });
    Object.assign(f.stripe.customers, {
      retrieve: jest.fn(async () => customer),
    });
    Object.assign(f.request.user, { email: "payer@example.test" });
    getMockStore().subscriptions.set("another_server", {
      guildId: "another_server",
      tier: "basic",
      status: "active",
      subscriptionType: "stripe",
      stripeCustomerId: "cus_intro",
      stripeSubscriptionId: "sub_other",
      startDate: "2026-01-01",
    });
    await expect(
      createCheckoutSession({
        ...f.request,
        expectedOffer: "basic_annual_intro_v1",
      }),
    ).resolves.toContain("checkout.stripe.com");
    expect(
      getMockStore().purchaseAttempts.get(f.request.guildId)?.checkout
        .discounts,
    ).toEqual([{ coupon: "coupon_annual" }]);
    expect(captureEvent).toHaveBeenCalledWith(
      "billing_checkout_created",
      expect.objectContaining({
        properties: expect.objectContaining({
          offer: "basic_annual_intro_v1",
          promo_present: false,
        }),
      }),
    );
  });
  test.each(["disabled", "ended"])(
    "new annual enrollment after %s cannot silently accept stale offer",
    async (decision) => {
      const f = annualFixture();
      if (decision === "disabled")
        Object.assign(config.stripe.basicIntroOffer, empty, {
          annualCouponId: "",
        });
      else
        config.stripe.basicIntroOffer.enrollmentEndsAt = new Date(
          now,
        ).toISOString();
      await expect(
        createCheckoutSession({
          ...f.request,
          expectedOffer: "basic_annual_intro_v1",
        }),
      ).rejects.toThrow("changed");
      expect(getMockStore().purchaseAttempts.size).toBe(0);
      expect(f.stripe.checkout.sessions.create).not.toHaveBeenCalled();
    },
  );
  test("wrong client labels cannot change actual annual coupon identity", async () => {
    const f = annualFixture();
    await createCheckoutSession({
      ...f.request,
      tier: "pro",
      interval: "month",
      expectedOffer: "basic_annual_intro_v1",
    });
    expect(
      getMockStore().purchaseAttempts.get(f.request.guildId)?.checkout
        .discounts,
    ).toEqual([{ coupon: "coupon_annual" }]);
  });
  test("a selected stale Basic annual Price cannot silently become a regular purchase", async () => {
    const f = annualFixture();
    const oldPrice = { ...f.price, id: "price_old" };
    f.stripe.prices.retrieve.mockImplementation(async (id) =>
      id === oldPrice.id ? oldPrice : f.price,
    );
    await expect(
      createCheckoutSession({ ...f.request, priceId: oldPrice.id }),
    ).rejects.toThrow("changed");
    expect(getMockStore().purchaseAttempts.size).toBe(0);
  });
  test("each cadence can be enabled alone and missing annual stays inactive", async () => {
    const f = annualFixture();
    config.stripe.basicIntroOffer.annualCouponId = "";
    await expect(
      getBasicIntroOffer({
        stripe: f.request.stripe,
        plans: f.plans,
        interval: "year",
      }),
    ).resolves.toEqual({ status: "inactive" });
    config.stripe.basicIntroOffer.annualCouponId = "coupon_annual";
    config.stripe.basicIntroOffer.couponId = "";
    await expect(
      getBasicIntroOffer({ stripe: f.request.stripe, plans: f.plans }),
    ).resolves.toEqual({ status: "inactive" });
    await expect(
      createCheckoutSession({
        ...f.request,
        expectedOffer: "basic_annual_intro_v1",
      }),
    ).resolves.toContain("checkout.stripe.com");
  });
  test.each([
    "amount",
    "mode",
    "lookup",
    "quantity transform",
    "duration",
    "coupon amount",
    "product",
    "deadline",
    "portal",
    "missing shared start",
  ])("annual %s mismatch fails closed", async (kind) => {
    const f = annualFixture();
    if (kind === "amount") f.price.unit_amount = 9999;
    if (kind === "mode") f.price.livemode = true;
    if (kind === "lookup")
      f.price.lookup_key = config.stripe.lookupKeys.proAnnual;
    if (kind === "quantity transform")
      Object.assign(f.price, {
        transform_quantity: { divide_by: 2, round: "up" },
      });
    if (kind === "duration") f.coupon.duration = "repeating";
    if (kind === "coupon amount") f.coupon.percent_off = 50;
    if (kind === "product") f.coupon.applies_to.products = ["prod_other"];
    if (kind === "deadline") f.coupon.redeem_by = now / 1000 + 3600;
    if (kind === "portal") f.portal.features.subscription_update.enabled = true;
    if (kind === "missing shared start")
      config.stripe.basicIntroOffer.startsAt = "";
    await expect(
      getBasicIntroOffer({
        stripe: f.request.stripe,
        plans: f.plans,
        interval: "year",
      }),
    ).resolves.toEqual({ status: "unavailable" });
  });
  test("alternate promotion is explicit, and switching to the annual offer supersedes it", async () => {
    const f = annualFixture();
    await createCheckoutSession({
      ...f.request,
      promotionCode: "OTHER",
      offerChoice: "promotion",
      expectedOffer: "none",
    });
    expect(
      getMockStore().purchaseAttempts.get(f.request.guildId)?.checkout
        .discounts,
    ).toEqual([{ promotion_code: "promo_other" }]);
    await expect(
      createCheckoutSession({
        ...f.request,
        expectedOffer: "basic_annual_intro_v1",
      }),
    ).resolves.toContain("checkout.stripe.com");
  });
  test("verifies separate native once annual terms and leaves monthly independently available", async () => {
    const f = annualFixture();
    await expect(
      getBasicIntroOffer({
        stripe: f.request.stripe,
        plans: f.plans,
        interval: "year",
      }),
    ).resolves.toMatchObject({
      status: "available",
      id: "basic_annual_intro_v1",
      regularUnitAmount: 10000,
      discountedUnitAmount: 6000,
      durationMonths: 12,
      enrollmentEndsAt: null,
    });
    f.coupon.duration = "repeating";
    await expect(
      getBasicIntroOffer({
        stripe: f.request.stripe,
        plans: f.plans,
        interval: "year",
      }),
    ).resolves.toEqual({ status: "unavailable" });
    await expect(
      getBasicIntroOffer({ stripe: f.request.stripe, plans: f.plans }),
    ).resolves.toMatchObject({ status: "available", id: "basic_intro_v1" });
  });
  test.each(["disabled", "ended", "rotated"])(
    "frozen annual response-loss survives %s and cadence switch cannot rewrite",
    async (decision) => {
      const f = annualFixture();
      mockLostIntroCheckoutResponse(f.stripe);
      await expect(
        createCheckoutSession({
          ...f.request,
          expectedOffer: "basic_annual_intro_v1",
        }),
      ).rejects.toThrow("lost response");
      const frozen = structuredClone(
        getMockStore().purchaseAttempts.get(f.request.guildId)?.checkout,
      );
      expect(frozen?.discounts).toEqual([{ coupon: "coupon_annual" }]);
      expect(frozen?.subscription_data?.metadata).toMatchObject({
        intro_offer_id: "basic_annual_intro_v1",
      });
      if (decision === "disabled")
        Object.assign(config.stripe.basicIntroOffer, empty, {
          annualCouponId: "",
        });
      if (decision === "ended")
        config.stripe.basicIntroOffer.enrollmentEndsAt = new Date(
          now,
        ).toISOString();
      if (decision === "rotated")
        Object.assign(config.stripe.basicIntroOffer, {
          annualCouponId: "coupon_new",
          portalConfigurationId: "bpc_new",
        });
      await expect(
        getGuildBasicIntroOffer({
          stripe: f.request.stripe,
          guildId: f.request.guildId,
          payerId: "payer",
          interval: "year",
        }),
      ).resolves.toMatchObject({
        status: "available",
        id: "basic_annual_intro_v1",
      });
      await expect(
        createCheckoutSession({
          ...f.request,
          expectedOffer: "basic_annual_intro_v1",
        }),
      ).resolves.toContain("checkout.stripe.com");
      expect(
        getMockStore().purchaseAttempts.get(f.request.guildId)?.checkout,
      ).toEqual(frozen);
      await expect(
        createCheckoutSession({
          ...f.request,
          priceId: "price_basic",
          expectedOffer: "basic_intro_v1",
        }),
      ).rejects.toThrow();
      expect(f.stripe.checkout.sessions.create).toHaveBeenCalledTimes(2);
    },
  );
  test("annual stale monthly expectation and promotion stacking fail before reservation", async () => {
    const f = annualFixture();
    await expect(
      createCheckoutSession({ ...f.request, expectedOffer: "basic_intro_v1" }),
    ).rejects.toThrow("changed");
    await expect(
      createCheckoutSession({ ...f.request, promotionCode: "OTHER" }),
    ).rejects.toThrow("Choose");
    expect(getMockStore().purchaseAttempts.size).toBe(0);
  });
  test.each(["failed", "partial"])(
    "annual unavailable cannot bypass with %s catalog",
    async (kind) => {
      const f = annualFixture();
      if (kind === "failed")
        f.stripe.prices.list.mockRejectedValue(new Error("catalog"));
      else
        f.stripe.prices.list.mockResolvedValue({
          data: [f.price].filter(() => false),
        });
      await expect(createCheckoutSession(f.request)).rejects.toThrow(
        "unavailable",
      );
      expect(getMockStore().purchaseAttempts.size).toBe(0);
    },
  );
});
