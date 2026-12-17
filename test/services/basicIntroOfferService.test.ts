/** @jest-environment node */
import {
  mockLostIntroCheckoutResponse,
  emptyIntroSettings as empty,
  monthlyIntroPlans as plans,
  monthlyIntroRequest,
  setUpIntroCampaign,
  useIntroOfferLedger,
} from "../fixtures/basicIntroOfferHarness";
import { config } from "../../src/services/configService";
import {
  getBasicIntroOffer,
  getGuildBasicIntroOffer,
} from "../../src/services/basicIntroOfferService";
import { createCheckoutSession } from "../../src/services/billingService";
import { getMockStore } from "../../src/repositories/mockStore";
import { clearGuildSubscriptionCache } from "../../src/services/subscriptionService";
import {
  introNow as now,
  introSettings as settings,
  introOfferStripe as fixture,
  introPurchaseFixture as purchaseFixture,
} from "../fixtures/introOfferPurchase";

useIntroOfferLedger();

it("keeps the introductory offer inactive with no environment configuration", () => {
  expect(config.stripe).toMatchObject({
    basicIntroOffer: {
      couponId: "",
      annualCouponId: "",
      startsAt: "",
      enrollmentEndsAt: "",
      portalConfigurationId: "",
    },
  });
});

test("verifies native terms before exposing the exact public offer", async () => {
  Object.assign(config.stripe.basicIntroOffer, settings);
  const { client } = fixture();
  await expect(
    getBasicIntroOffer({ stripe: client, plans, now }),
  ).resolves.toEqual({
    status: "available",
    id: "basic_intro_v1",
    priceId: "price_basic",
    currency: "usd",
    regularUnitAmount: 1000,
    discountedUnitAmount: 600,
    percentOff: 40,
    durationMonths: 3,
    enrollmentEndsAt: settings.enrollmentEndsAt,
  });
});

test.each(["couponId", "startsAt", "portalConfigurationId"])(
  "partial config missing %s is unavailable",
  async (missing) => {
    Object.assign(config.stripe.basicIntroOffer, settings, { [missing]: "" });
    await expect(
      getBasicIntroOffer({ stripe: fixture().client, plans, now }),
    ).resolves.toEqual({ status: "unavailable" });
  },
);

test.each(["invalid", "2026-10-01T00:00:00Z"])(
  "invalid or inverted end %s is unavailable",
  async (enrollmentEndsAt) => {
    Object.assign(config.stripe.basicIntroOffer, settings, {
      enrollmentEndsAt,
    });
    await expect(
      getBasicIntroOffer({ stripe: fixture().client, plans, now }),
    ).resolves.toEqual({ status: "unavailable" });
  },
);

test.each([
  ["not started", Date.parse("2026-09-30T23:59:59Z"), "inactive"],
  ["cutoff", Date.parse(settings.enrollmentEndsAt), "expired"],
] as const)("%s offer cannot enroll", async (_, instant, status) => {
  Object.assign(config.stripe.basicIntroOffer, settings);
  await expect(
    getBasicIntroOffer({ stripe: fixture().client, plans, now: instant }),
  ).resolves.toEqual({ status });
});

test.each([
  { active: false },
  { livemode: true },
  { currency: "eur" },
  { unit_amount: 1200 },
  { billing_scheme: "tiered" },
  {
    recurring: { interval: "year", interval_count: 1, usage_type: "licensed" },
  },
  {
    recurring: { interval: "month", interval_count: 2, usage_type: "licensed" },
  },
  {
    recurring: { interval: "month", interval_count: 1, usage_type: "metered" },
  },
])("rejects wrong native price %p", async (change) => {
  Object.assign(config.stripe.basicIntroOffer, settings);
  const { price, client } = fixture();
  Object.assign(price, change);
  await expect(
    getBasicIntroOffer({ stripe: client, plans, now }),
  ).resolves.toEqual({ status: "unavailable" });
});

test.each([
  { valid: false },
  { livemode: true },
  { percent_off: 39 },
  { amount_off: 400 },
  { duration: "forever" },
  { duration_in_months: 2 },
  { redeem_by: Date.parse(settings.enrollmentEndsAt) / 1000 + 3599 },
  { applies_to: { products: ["prod_pro"] } },
  { deleted: true },
])("rejects malformed native coupon %p", async (change) => {
  Object.assign(config.stripe.basicIntroOffer, settings);
  const { coupon, client } = fixture();
  Object.assign(coupon, change);
  await expect(
    getBasicIntroOffer({ stripe: client, plans, now }),
  ).resolves.toEqual({ status: "unavailable" });
});

test.each([
  { active: false },
  { livemode: true },
  {
    features: {
      subscription_update: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: { enabled: true },
    },
  },
  {
    features: {
      subscription_update: { enabled: false },
      payment_method_update: { enabled: false },
      subscription_cancel: { enabled: true },
    },
  },
])("rejects unsafe native portal %p", async (change) => {
  Object.assign(config.stripe.basicIntroOffer, settings);
  const { portal, client } = fixture();
  Object.assign(portal, change);
  await expect(
    getBasicIntroOffer({ stripe: client, plans, now }),
  ).resolves.toEqual({ status: "unavailable" });
});

test("provider failure and missing Basic price never advertise an offer", async () => {
  Object.assign(config.stripe.basicIntroOffer, settings);
  const { stripe, client } = fixture();
  stripe.coupons.retrieve.mockRejectedValue(new Error("provider down"));
  await expect(
    getBasicIntroOffer({ stripe: client, plans, now }),
  ).resolves.toEqual({ status: "unavailable" });
  await expect(
    getBasicIntroOffer({ stripe: fixture().client, plans: [], now }),
  ).resolves.toEqual({ status: "unavailable" });
});

describe("remaining offer boundary cases", () => {
  beforeEach(() => setUpIntroCampaign());
  afterEach(() => {
    jest.useRealTimers();
    clearGuildSubscriptionCache();
  });

  test.each([
    { lookup_key: "pro_monthly" },
    { transform_quantity: { divide_by: 2, round: "up" } },
  ])("native Price mismatch %p cannot qualify", async (change) => {
    const { price, client } = fixture();
    Object.assign(price, change);
    await expect(
      getBasicIntroOffer({ stripe: client, plans }),
    ).resolves.toEqual({ status: "unavailable" });
  });

  test("non-ISO dates do not activate an offer", async () => {
    config.stripe.basicIntroOffer.startsAt = "October 1, 2026";
    await expect(
      getBasicIntroOffer({ stripe: fixture().client, plans }),
    ).resolves.toEqual({ status: "unavailable" });
  });

  test("provider validation crossing cutoff cannot authorize a new coupon reservation", async () => {
    const { stripe, client } = fixture();
    stripe.prices.retrieve.mockImplementation(async () => {
      jest.setSystemTime(Date.parse(settings.enrollmentEndsAt));
      return fixture().price;
    });
    await expect(
      getBasicIntroOffer({ stripe: client, plans }),
    ).resolves.toEqual({ status: "expired" });
  });

  test("shared caller resolves its manual promotion instead of silently losing it", async () => {
    const { request } = purchaseFixture();
    await createCheckoutSession({
      ...request,
      promotionCode: "OTHER",
      offerChoice: "promotion",
      expectedOffer: "none",
    });
    expect(
      getMockStore().purchaseAttempts.get(request.guildId)?.checkout.discounts,
    ).toEqual([{ promotion_code: "promo_other" }]);
  });

  test("unavailable sale cannot block an actual Pro price mislabeled by a caller", async () => {
    const { request, coupon } = purchaseFixture();
    coupon.percent_off = 39;
    await createCheckoutSession({
      ...request,
      priceId: "price_pro",
      tier: "basic",
      interval: "month",
    });
    expect(
      getMockStore().purchaseAttempts.get(request.guildId)?.checkout.discounts,
    ).toBeUndefined();
  });

  test("matching reservation remains available to its payer after the enrollment off-switch", async () => {
    const { request } = purchaseFixture();
    await createCheckoutSession(request);
    Object.assign(config.stripe.basicIntroOffer, empty);
    await expect(
      getGuildBasicIntroOffer({
        stripe: request.stripe,
        guildId: request.guildId,
        payerId: "payer",
      }),
    ).resolves.toMatchObject({ status: "available", id: "basic_intro_v1" });
    await expect(
      getGuildBasicIntroOffer({
        stripe: request.stripe,
        guildId: request.guildId,
        payerId: "other",
      }),
    ).resolves.toEqual({ status: "inactive" });
  });
});

test("a native account read crossing cutoff cannot create a new introductory reservation", async () => {
  setUpIntroCampaign();
  const { request, stripe } = purchaseFixture();
  stripe.accounts.retrieve.mockImplementationOnce(async () => {
    jest.setSystemTime(Date.parse(settings.enrollmentEndsAt));
    return { id: "acct-owned" };
  });
  try {
    await expect(
      createCheckoutSession(monthlyIntroRequest(request)),
    ).rejects.toThrow("changed");
    expect(getMockStore().purchaseAttempts.size).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

describe("configured-offer price classification failures", () => {
  const originalFallback = config.stripe.priceBasic;
  beforeEach(() => {
    setUpIntroCampaign();
    config.stripe.priceBasic = "";
  });
  afterEach(() => {
    jest.useRealTimers();
    config.stripe.priceBasic = originalFallback;
    clearGuildSubscriptionCache();
  });

  test("priceId-only Basic caller cannot lose its offer during catalog failure", async () => {
    const { request, stripe } = purchaseFixture();
    stripe.prices.list.mockRejectedValue(new Error("catalog unavailable"));
    await expect(createCheckoutSession(request)).rejects.toThrow("unavailable");
    expect(getMockStore().purchaseAttempts.size).toBe(0);
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  test("Pro-only catalog cannot let an actual Basic price fall through at regular price", async () => {
    const { request, stripe, price } = purchaseFixture();
    stripe.prices.list.mockResolvedValue({
      data: [
        {
          ...price,
          id: "price_pro",
          lookup_key: config.stripe.lookupKeys.proMonthly,
        },
      ],
    });
    await expect(
      createCheckoutSession({ ...request, tier: "basic", interval: "month" }),
    ).rejects.toThrow("unavailable");
    expect(getMockStore().purchaseAttempts.size).toBe(0);
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  test.each([
    ["price_pro", "proMonthly", "month"],
    ["price_basic_annual", "basicAnnual", "year"],
    ["price_pro_annual", "proAnnual", "year"],
  ] as const)(
    "native %s remains purchasable during catalog failure",
    async (priceId, lookup, interval) => {
      const { request, stripe, price } = purchaseFixture();
      stripe.prices.list.mockRejectedValue(new Error("catalog unavailable"));
      Object.assign(price, {
        id: priceId,
        lookup_key: config.stripe.lookupKeys[lookup],
        recurring: { interval, interval_count: 1, usage_type: "licensed" },
      });
      await createCheckoutSession({
        ...request,
        priceId,
        tier: "basic",
        interval: "month",
      });
      expect(
        getMockStore().purchaseAttempts.get(request.guildId)?.checkout
          .discounts,
      ).toBeUndefined();
      expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
    },
  );

  test("ambiguous Basic and Pro lookup configuration cannot authorize regular-price fallback", async () => {
    const previous = config.stripe.lookupKeys.proMonthly;
    config.stripe.lookupKeys.proMonthly = config.stripe.lookupKeys.basicMonthly;
    try {
      const { request, stripe } = purchaseFixture();
      stripe.prices.list.mockRejectedValue(new Error("catalog unavailable"));
      await expect(createCheckoutSession(request)).rejects.toThrow(
        "unavailable",
      );
      expect(getMockStore().purchaseAttempts.size).toBe(0);
      expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
    } finally {
      config.stripe.lookupKeys.proMonthly = previous;
    }
  });

  test("unclassifiable selected native price fails closed during catalog failure", async () => {
    const { request, stripe } = purchaseFixture();
    stripe.prices.list.mockRejectedValue(new Error("catalog unavailable"));
    stripe.prices.retrieve.mockRejectedValue(new Error("price unavailable"));
    await expect(createCheckoutSession(request)).rejects.toThrow("unavailable");
    expect(getMockStore().purchaseAttempts.size).toBe(0);
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });
});

describe("open-ended introductory enrollment", () => {
  beforeEach(() => setUpIntroCampaign({ settings: { enrollmentEndsAt: "" } }));
  afterEach(() => {
    jest.useRealTimers();
    clearGuildSubscriptionCache();
  });
  function openFixture() {
    const value = purchaseFixture();
    value.coupon.redeem_by = null;
    return value;
  }

  test("no enrollment end means a verified open-ended offer, with a three-month individual term", async () => {
    const { request } = openFixture();
    await expect(
      getBasicIntroOffer({ stripe: request.stripe, plans }),
    ).resolves.toMatchObject({
      status: "available",
      enrollmentEndsAt: null,
      durationMonths: 3,
      percentOff: 40,
    });
    jest.setSystemTime(Date.parse("2030-01-01T00:00:00Z"));
    await expect(
      getBasicIntroOffer({ stripe: request.stripe, plans }),
    ).resolves.toMatchObject({
      status: "available",
      enrollmentEndsAt: null,
      durationMonths: 3,
    });
  });

  test("a finite provider redemption deadline is unsafe for open-ended enrollment", async () => {
    const { request, coupon, stripe } = openFixture();
    coupon.redeem_by = Date.parse(settings.enrollmentEndsAt) / 1000 + 3600;
    await expect(
      getBasicIntroOffer({ stripe: request.stripe, plans }),
    ).resolves.toEqual({ status: "unavailable" });
    await expect(createCheckoutSession(request)).rejects.toThrow("unavailable");
    expect(getMockStore().purchaseAttempts.size).toBe(0);
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  test.each(["disabled", "ended"])(
    "deliberately %s enrollment preserves frozen attempts and refuses a fresh coupon",
    async (decision) => {
      const { request, stripe } = openFixture();
      mockLostIntroCheckoutResponse(stripe);
      await expect(
        createCheckoutSession(monthlyIntroRequest(request)),
      ).rejects.toThrow("lost response");
      const frozen = structuredClone(
        getMockStore().purchaseAttempts.get(request.guildId)?.checkout,
      );
      expect(frozen?.discounts).toEqual([{ coupon: "coupon_intro" }]);
      expect(frozen?.metadata).not.toHaveProperty(
        "intro_offer_enrollment_ends_at",
      );
      expect(frozen?.subscription_data?.metadata).not.toHaveProperty(
        "intro_offer_enrollment_ends_at",
      );
      if (decision === "disabled")
        Object.assign(config.stripe.basicIntroOffer, empty);
      else
        config.stripe.basicIntroOffer.enrollmentEndsAt = new Date(
          now,
        ).toISOString();
      await expect(
        getGuildBasicIntroOffer({
          stripe: request.stripe,
          guildId: request.guildId,
          payerId: "payer",
        }),
      ).resolves.toMatchObject({ status: "available", enrollmentEndsAt: null });
      await expect(
        createCheckoutSession(monthlyIntroRequest(request)),
      ).resolves.toContain("checkout.stripe.com");
      expect(
        getMockStore().purchaseAttempts.get(request.guildId)?.checkout,
      ).toEqual(frozen);
      expect(stripe.checkout.sessions.create.mock.calls[1]).toEqual(
        stripe.checkout.sessions.create.mock.calls[0],
      );
      await expect(
        createCheckoutSession({
          ...request,
          guildId: "222222222222222222",
          expectedOffer: "basic_intro_v1",
        }),
      ).rejects.toThrow(decision === "disabled" ? "changed" : "unavailable");
      expect(getMockStore().purchaseAttempts.has("222222222222222222")).toBe(
        false,
      );
      expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(2);
    },
  );
});
