/** @jest-environment node */
import {
  emptyIntroSettings as empty,
  monthlyIntroRequest,
  monthlyProRequest,
  setUpIntroCampaign,
  useIntroOfferLedger,
} from "../fixtures/basicIntroOfferHarness";
import { config } from "../../src/services/configService";
import type Stripe from "stripe";
import type { StripeClient } from "../../src/types/stripe";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import SubscriptionDetails from "../../src/frontend/components/SubscriptionDetails";
import {
  createCheckoutSession,
  createPortalSession,
  getBillingSnapshot,
  type BillingSnapshot,
} from "../../src/services/billingService";
import { getProviderSubscriptionDetails } from "../../src/services/basicIntroOfferService";
import { getMockStore } from "../../src/repositories/mockStore";
import { clearGuildSubscriptionCache } from "../../src/services/subscriptionService";
import {
  introNow as now,
  introSettings as settings,
  introPurchaseFixture as purchaseFixture,
} from "../fixtures/introOfferPurchase";

useIntroOfferLedger();

function renderIntroSubscription(
  details: BillingSnapshot["subscriptionDetails"],
) {
  return renderToStaticMarkup(
    createElement(
      MantineProvider,
      {},
      createElement(SubscriptionDetails, { details }),
    ),
  );
}

describe("existing native introductory discount", () => {
  function subscriberFixture() {
    const base = purchaseFixture();
    const discount = {
      id: "di_intro",
      end: Date.parse("2027-01-12T12:00:00Z") / 1000,
      start: now / 1000,
      source: { type: "coupon", coupon: base.coupon },
      promotion_code: null,
    };
    const subscription = {
      id: "sub_intro",
      status: "active",
      livemode: false,
      customer: "cus_intro",
      metadata: {
        guild_id: base.request.guildId,
        intro_offer_id: "basic_intro_v1",
        intro_offer_coupon_id: "coupon_intro",
        intro_offer_portal_configuration_id: "bpc_intro",
      },
      discounts: [discount],
      items: {
        data: [
          {
            id: "si_intro",
            quantity: 1,
            price: base.price,
            current_period_end: Date.parse("2026-11-12T12:00:00Z") / 1000,
            discounts: [],
          },
        ],
      },
    };
    const stripe = {
      ...base.stripe,
      subscriptions: {
        retrieve: jest.fn(async () => subscription),
        list: jest.fn(async () => ({ data: [subscription], has_more: false })),
      },
      customers: {
        ...base.stripe.customers,
        retrieve: jest.fn(async () => ({
          id: "cus_intro",
          metadata: { discord_id: "payer" },
        })),
      },
      billingPortal: {
        ...base.stripe.billingPortal,
        sessions: {
          create: jest.fn<
            Promise<{ url: string }>,
            [Stripe.BillingPortal.SessionCreateParams]
          >(async () => ({
            url: "https://billing.stripe.com/manage",
          })),
        },
      },
    };
    getMockStore().subscriptions.set(base.request.guildId, {
      guildId: base.request.guildId,
      subscriptionType: "stripe",
      tier: "basic",
      status: "active",
      stripeCustomerId: "cus_intro",
      stripeSubscriptionId: "sub_intro",
      startDate: "2026-10-12T12:00:00Z",
    });
    return {
      ...base,
      discount,
      subscription,
      stripe,
      request: { ...base.request, stripe: stripe as unknown as StripeClient },
    };
  }

  function expectIntroPortalConfiguration(
    stripe: ReturnType<typeof subscriberFixture>["stripe"],
  ) {
    expect(stripe.billingPortal.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({ configuration: "bpc_intro" }),
    );
  }

  function otherServerDiscountFixture() {
    const { request, stripe, subscription, discount } = subscriberFixture();
    const otherSubscription = {
      ...subscription,
      id: "sub_other_intro",
      metadata: { ...subscription.metadata, guild_id: "222222222222222222" },
      discounts: [discount],
    };
    subscription.discounts = [];
    return { request, stripe, subscription, discount, otherSubscription };
  }

  beforeEach(() => {
    setUpIntroCampaign();
    config.stripe.subscriptionTransitionsEnabled = true;
  });
  afterEach(() => {
    jest.useRealTimers();
    config.stripe.subscriptionTransitionsEnabled = false;
    clearGuildSubscriptionCache();
  });

  test("existing selections go to an explicit offer review before any provider change", async () => {
    const { request, stripe, subscription } = subscriberFixture();
    subscription.discounts = [];
    await expect(
      createCheckoutSession(monthlyIntroRequest(request)),
    ).resolves.toContain("plan=basic");
    expect(stripe.billingPortal.sessions.create).not.toHaveBeenCalled();
  });

  test("expanded provider customer works when the local customer pointer is absent", async () => {
    const { request, stripe, subscription } = subscriberFixture();
    const pointer = getMockStore().subscriptions.get(request.guildId)!;
    delete pointer.stripeCustomerId;
    Object.assign(subscription, { customer: { id: "cus_intro" } });
    await expect(createPortalSession(request)).resolves.toContain(
      "billing.stripe.com",
    );
    expect(stripe.customers.retrieve).toHaveBeenCalledWith("cus_intro");
  });

  test("snapshot uses actual native price, discount and renewal", async () => {
    const { request } = subscriberFixture();
    const result = await getBillingSnapshot({
      stripe: request.stripe,
      guildId: request.guildId,
      payerId: "payer",
    });
    expect(result.introOffer).toMatchObject({ status: "available" });
    expect(result.subscriptionDetails).toMatchObject({
      status: "available",
      priceId: "price_basic",
      currency: "usd",
      unitAmount: 1000,
      discountedUnitAmount: 600,
      interval: "month",
      renewalAt: "2026-11-12T12:00:00.000Z",
      discount: {
        percentOff: 40,
        durationMonths: 3,
        endsAt: "2027-01-12T12:00:00.000Z",
        introductory: true,
      },
      planChangesRestricted: false,
    });
  });

  test.each(["applicable", "inapplicable", "unrestricted"])(
    "displays only a natively %s product discount",
    async (applicability) => {
      const f = subscriberFixture();
      Object.assign(f.subscription, { metadata: {} });
      Object.assign(f.price, {
        id: "price_pro",
        product: "prod_pro",
        unit_amount: 2400,
      });
      if (applicability === "unrestricted")
        Reflect.deleteProperty(f.coupon, "applies_to");
      else
        f.coupon.applies_to.products = [
          applicability === "applicable" ? "prod_pro" : "prod_basic",
        ];
      const result = await getProviderSubscriptionDetails(
        f.request.stripe,
        await f.request.stripe.subscriptions.retrieve("sub_intro"),
      );
      expect(result).toMatchObject({
        status: "available",
        unitAmount: 2400,
        discountedUnitAmount: applicability === "inapplicable" ? null : 1440,
        discount:
          applicability === "inapplicable"
            ? null
            : expect.objectContaining({ percentOff: 40 }),
      });
      if (applicability === "unrestricted")
        expect(f.stripe.coupons.retrieve).toHaveBeenCalledWith("coupon_intro", {
          expand: ["applies_to"],
        });
    },
  );

  test("inapplicable amount-off coupon does not obscure the native price in another currency", async () => {
    const f = subscriberFixture();
    Object.assign(f.price, {
      id: "price_pro",
      product: "prod_pro",
      unit_amount: 2400,
    });
    Object.assign(f.coupon, {
      percent_off: null,
      amount_off: 400,
      currency: "eur",
    });
    const result = await getBillingSnapshot({
      stripe: f.request.stripe,
      guildId: f.request.guildId,
    });
    expect(result.subscriptionDetails).toMatchObject({
      status: "available",
      unitAmount: 2400,
      discountedUnitAmount: null,
      discount: null,
    });
  });

  test.each(["string coupon", "expanded product", "missing product"])(
    "resolves native applicability with %s",
    async (representation) => {
      const f = subscriberFixture();
      if (representation === "string coupon")
        Object.assign(f.discount.source, { coupon: "coupon_intro" });
      if (representation === "expanded product")
        Object.assign(f.price, {
          product: { id: "prod_basic", object: "product" },
        });
      if (representation === "missing product")
        Reflect.deleteProperty(f.price, "product");
      const result = await getBillingSnapshot({
        stripe: f.request.stripe,
        guildId: f.request.guildId,
      });
      expect(result.subscriptionDetails).toMatchObject(
        representation === "missing product"
          ? { status: "unavailable" }
          : { status: "available", discountedUnitAmount: 600 },
      );
      if (representation === "string coupon")
        expect(f.stripe.coupons.retrieve).toHaveBeenCalledWith("coupon_intro", {
          expand: ["applies_to"],
        });
    },
  );

  test.each(["resolved", "failed", "mismatched"])(
    "retrieves omitted coupon applicability before display: %s",
    async (outcome) => {
      const f = subscriberFixture();
      const omitted = { ...f.coupon };
      Reflect.deleteProperty(omitted, "applies_to");
      Object.assign(f.discount.source, { coupon: omitted });
      if (outcome === "failed")
        f.stripe.coupons.retrieve.mockRejectedValue(
          new Error("eligibility unavailable"),
        );
      if (outcome === "mismatched") f.coupon.id = "wrong-coupon";
      const result = await getBillingSnapshot({
        stripe: f.request.stripe,
        guildId: f.request.guildId,
      });
      expect(result.subscriptionDetails).toMatchObject(
        outcome === "resolved"
          ? { status: "available", discountedUnitAmount: 600 }
          : { status: "unavailable" },
      );
      expect(f.stripe.coupons.retrieve).toHaveBeenCalledWith("coupon_intro", {
        expand: ["applies_to"],
      });
    },
  );

  test.each([-86400, 86400])(
    "custom cancel_at offset %i does not promise a normal renewal",
    async (offset) => {
      const f = subscriberFixture();
      Object.assign(f.subscription, {
        cancel_at: f.subscription.items.data[0].current_period_end + offset,
        cancel_at_period_end: false,
      });
      expect(
        await getProviderSubscriptionDetails(
          f.request.stripe,
          await f.request.stripe.subscriptions.retrieve("sub_intro"),
        ),
      ).toEqual({ status: "unavailable" });
    },
  );
  test("native dated period-end cancellation keeps the date and no-renewal display", async () => {
    const f = subscriberFixture();
    const cancellationAt = "2026-11-12T12:00:00.000Z";
    getMockStore().subscriptions.get(f.request.guildId)!.nextBillingDate =
      cancellationAt;
    Object.assign(f.subscription, {
      cancel_at: f.subscription.items.data[0].current_period_end,
      cancel_at_period_end: false,
    });
    const snapshot = await getBillingSnapshot({
      stripe: f.request.stripe,
      guildId: f.request.guildId,
    });
    expect(snapshot).toMatchObject({ cancellationAt, nextBillingDate: null });
    expect(snapshot.subscriptionDetails).toMatchObject({
      status: "available",
      cancelAtPeriodEnd: true,
      renewalAt: cancellationAt,
    });
    const html = renderIntroSubscription(snapshot.subscriptionDetails);
    expect(html).toContain("Cancels on");
    expect(html).toContain("No automatic renewal.");
    expect(html).not.toContain("Next renewal:");
  });

  test.each([-86400, 86400])(
    "keeps a custom cancellation date when price details are unavailable (%i)",
    async (offset) => {
      const f = subscriberFixture();
      const cancelAt = f.subscription.items.data[0].current_period_end + offset;
      Object.assign(f.subscription, {
        cancel_at: cancelAt,
        cancel_at_period_end: false,
      });
      const snapshot = await getBillingSnapshot({
        stripe: f.request.stripe,
        guildId: f.request.guildId,
      });
      expect(snapshot).toMatchObject({
        cancellationAt: new Date(cancelAt * 1000).toISOString(),
        subscriptionDetails: { status: "unavailable" },
      });
    },
  );

  test("saved cancellation date survives a provider outage without promising renewal", async () => {
    const f = subscriberFixture();
    const cancellationAt = "2026-11-12T12:00:00.000Z";
    Object.assign(getMockStore().subscriptions.get(f.request.guildId)!, {
      cancellationAt,
      nextBillingDate: cancellationAt,
    });
    f.stripe.subscriptions.retrieve.mockRejectedValue(
      new Error("provider unavailable"),
    );
    const snapshot = await getBillingSnapshot({
      stripe: f.request.stripe,
      guildId: f.request.guildId,
    });
    expect(snapshot).toMatchObject({
      cancellationAt,
      nextBillingDate: null,
      subscriptionDetails: { status: "unavailable" },
    });
  });

  test("mismatched provider identity cannot supply a cancellation date", async () => {
    const f = subscriberFixture();
    Object.assign(f.subscription, {
      customer: "cus_another",
      cancel_at: f.subscription.items.data[0].current_period_end,
    });
    const snapshot = await getBillingSnapshot({
      stripe: f.request.stripe,
      guildId: f.request.guildId,
    });
    expect(snapshot).toMatchObject({
      cancellationAt: null,
      subscriptionDetails: { status: "unavailable" },
    });
  });

  test("a verified provider removal clears a stale saved cancellation date", async () => {
    const f = subscriberFixture();
    getMockStore().subscriptions.set(f.request.guildId, {
      ...getMockStore().subscriptions.get(f.request.guildId),
      guildId: f.request.guildId,
      subscriptionType: "stripe",
      tier: "basic",
      status: "active",
      startDate: "2026-10-12T12:00:00Z",
      cancellationAt: "2026-11-12T12:00:00.000Z",
      nextBillingDate: "2026-11-12T12:00:00.000Z",
    });
    const snapshot = await getBillingSnapshot({
      stripe: f.request.stripe,
      guildId: f.request.guildId,
    });
    expect(snapshot).toMatchObject({
      cancellationAt: null,
      nextBillingDate: "2026-11-12T12:00:00.000Z",
    });
  });

  test("known native cancellation period survives the snapshot and actual display", async () => {
    const f = subscriberFixture();
    Object.assign(f.subscription, { cancel_at_period_end: true });
    const snapshot = await getBillingSnapshot({
      stripe: f.request.stripe,
      guildId: f.request.guildId,
    });
    expect(snapshot.subscriptionDetails).toMatchObject({
      cancelAtPeriodEnd: true,
      renewalAt: "2026-11-12T12:00:00.000Z",
    });
    const html = renderIntroSubscription(snapshot.subscriptionDetails);
    expect(html).toContain("Cancels on");
    expect(html).toContain(
      new Date("2026-11-12T12:00:00.000Z").toLocaleDateString(),
    );
    expect(html).toContain("No automatic renewal.");
    expect(html).not.toContain("Next renewal:");
    expect(html).not.toContain("has not supplied the end date");
  });

  test.each(["disabled", "rotated"])(
    "%s enrollment retains subscriber details and safe management",
    async (change) => {
      const { request, stripe, portal } = subscriberFixture();
      if (change === "rotated") portal.id = "bpc_next";
      Object.assign(
        config.stripe.basicIntroOffer,
        change === "disabled"
          ? empty
          : {
              ...settings,
              couponId: "coupon_next",
              portalConfigurationId: "bpc_next",
            },
      );
      const result = await getBillingSnapshot({
        stripe: request.stripe,
        guildId: request.guildId,
      });
      expect(result.subscriptionDetails).toMatchObject({
        status: "available",
        discountedUnitAmount: 600,
        planChangesRestricted: false,
      });
      await createPortalSession(request);
      expect(stripe.billingPortal.sessions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          configuration: change === "rotated" ? "bpc_next" : "bpc_intro",
        }),
      );
    },
  );

  test.each(["price_pro", "price_annual"])(
    "active introductory discount can review a move to %s",
    async (priceId) => {
      const { request, stripe } = subscriberFixture();
      await expect(
        createCheckoutSession({
          ...request,
          priceId,
          tier: priceId === "price_pro" ? "pro" : "basic",
          interval: priceId === "price_annual" ? "year" : "month",
        }),
      ).resolves.toContain("/billing?");
      expect(stripe.billingPortal.sessions.create).not.toHaveBeenCalled();
      expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
    },
  );

  test("discount expiry keeps payment management separate from plan review", async () => {
    const { request, stripe, discount } = subscriberFixture();
    jest.setSystemTime(discount.end * 1000);
    const snapshot = await getBillingSnapshot({
      stripe: request.stripe,
      guildId: request.guildId,
    });
    expect(snapshot.subscriptionDetails).toMatchObject({
      status: "available",
      discountedUnitAmount: null,
      discount: null,
      planChangesRestricted: false,
    });
    await createPortalSession(request);
    expect(
      stripe.billingPortal.sessions.create.mock.calls[0][0],
    ).toHaveProperty("configuration", "bpc_intro");
    await expect(
      createCheckoutSession(monthlyProRequest(request)),
    ).resolves.toContain("plan=pro");
    expect(stripe.billingPortal.sessions.create).toHaveBeenCalledTimes(1);
  });

  test("provider detail failure is unavailable, never a fabricated regular price", async () => {
    const { request, stripe } = subscriberFixture();
    stripe.subscriptions.retrieve.mockRejectedValue(
      new Error("provider unavailable"),
    );
    const result = await getBillingSnapshot({
      stripe: request.stripe,
      guildId: request.guildId,
    });
    expect(result.subscriptionDetails).toEqual({ status: "unavailable" });
    await expect(createPortalSession(request)).rejects.toThrow();
    expect(stripe.billingPortal.sessions.create).not.toHaveBeenCalled();
  });

  test("another server discount does not prevent this server from reviewing a change", async () => {
    const { request, stripe, subscription, discount, otherSubscription } =
      otherServerDiscountFixture();
    stripe.subscriptions.list.mockResolvedValue({
      data: [subscription, otherSubscription],
      has_more: false,
    });
    const snapshot = await getBillingSnapshot({
      stripe: request.stripe,
      guildId: request.guildId,
    });
    expect(snapshot.subscriptionDetails).toMatchObject({
      status: "available",
      discount: null,
      discountedUnitAmount: null,
      planChangesRestricted: false,
      planChangeRestrictionEndsAt: null,
    });
    expect(JSON.stringify(snapshot.subscriptionDetails)).not.toContain(
      "222222222222222222",
    );
    await createPortalSession(request);
    expectIntroPortalConfiguration(stripe);
    await expect(
      createCheckoutSession(monthlyProRequest(request)),
    ).resolves.toContain("plan=pro");
    expect(stripe.billingPortal.sessions.create).toHaveBeenCalledTimes(1);
    jest.setSystemTime(discount.end * 1000);
    await createCheckoutSession(monthlyProRequest(request));
    expect(stripe.billingPortal.sessions.create).toHaveBeenCalledTimes(1);
  });

  test("payment management does not scan unrelated customer subscriptions", async () => {
    const { request, stripe, subscription, otherSubscription } =
      otherServerDiscountFixture();
    stripe.subscriptions.list
      .mockResolvedValueOnce({ data: [subscription], has_more: true })
      .mockResolvedValueOnce({ data: [otherSubscription], has_more: false });
    await createPortalSession(request);
    expect(stripe.subscriptions.list).not.toHaveBeenCalled();
    expectIntroPortalConfiguration(stripe);
  });

  test("unrelated subscription reads do not block safe payment management", async () => {
    const { request, stripe } = subscriberFixture();
    stripe.subscriptions.list.mockRejectedValue(
      new Error("provider unavailable"),
    );
    await expect(createPortalSession(request)).resolves.toContain(
      "billing.stripe.com",
    );
    await expect(
      createCheckoutSession(monthlyProRequest(request)),
    ).resolves.toContain("plan=pro");
    expectIntroPortalConfiguration(stripe);
  });

  test.each(["invalid", "deleted", "retrieval_failed"])(
    "applied coupon %s retains actual term and safe management",
    async (lifecycle) => {
      const { request, stripe, coupon, discount } = subscriberFixture();
      if (lifecycle === "invalid") coupon.valid = false;
      else if (lifecycle === "deleted")
        Object.assign(discount.source, {
          coupon: { id: "coupon_intro", object: "coupon", deleted: true },
        });
      else {
        Object.assign(discount.source, { coupon: "coupon_intro" });
        stripe.coupons.retrieve.mockRejectedValue(
          new Error("coupon details unavailable"),
        );
      }
      const result = await getBillingSnapshot({
        stripe: request.stripe,
        guildId: request.guildId,
      });
      if (lifecycle === "invalid")
        expect(result.subscriptionDetails).toMatchObject({
          status: "available",
          discount: { endsAt: "2027-01-12T12:00:00.000Z", introductory: true },
          planChangesRestricted: false,
          planChangeRestrictionEndsAt: null,
        });
      else
        expect(result.subscriptionDetails).toEqual({ status: "unavailable" });
      await createPortalSession(request);
      expectIntroPortalConfiguration(stripe);
      await expect(
        createCheckoutSession(monthlyProRequest(request)),
      ).resolves.toContain("plan=pro");
      expect(discount.end).toBe(Date.parse("2027-01-12T12:00:00Z") / 1000);
    },
  );

  test("unsafe remaining-term portal never falls back to default management", async () => {
    const { request, stripe, portal } = subscriberFixture();
    portal.features.subscription_update.enabled = true;
    await expect(createPortalSession(request)).rejects.toThrow("configuration");
    expect(stripe.billingPortal.sessions.create).not.toHaveBeenCalled();
  });
});
