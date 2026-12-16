/** @jest-environment node */
import { useIntroOfferLedger } from "../fixtures/basicIntroOfferHarness";
import { config } from "../../src/services/configService";
import type { StripeClient, StripeSubscription } from "../../src/types/stripe";
import { getMockStore, resetMockStore } from "../../src/repositories/mockStore";
import { createPortalSession } from "../../src/services/billingService";
import { getProviderSubscriptionDetails } from "../../src/services/basicIntroOfferService";
import {
  introNow as now,
  introOfferStripe as fixture,
} from "../fixtures/introOfferPurchase";

useIntroOfferLedger();

describe("consumed annual once invoice evidence", () => {
  beforeEach(() =>
    jest.useFakeTimers({ now: Date.parse("2026-10-12T12:00:00Z") }),
  );
  afterEach(() => jest.useRealTimers());
  function annualInvoiceFixture() {
    const price = {
      ...fixture().price,
      id: "price_annual",
      unit_amount: 10000,
      lookup_key: config.stripe.lookupKeys.basicAnnual,
      recurring: {
        interval: "year",
        interval_count: 1,
        usage_type: "licensed",
      },
    };
    const end = Date.parse("2027-10-12T12:00:00Z") / 1000;
    const coupon = {
      ...fixture().coupon,
      id: "coupon_annual",
      duration: "once",
      duration_in_months: null,
    };
    const discount = {
      id: "di_annual",
      source: { type: "coupon", coupon },
      promotion_code: null,
      end: null,
    };
    const invoice = {
      id: "in_first",
      status: "paid",
      livemode: false,
      customer: "cus_intro",
      currency: "usd",
      billing_reason: "subscription_create",
      parent: { subscription_details: { subscription: "sub_annual" } },
      subtotal: 10000,
      total_excluding_tax: 6000,
      total: 6420,
      amount_paid: 6420,
      amount_remaining: 0,
      starting_balance: 0,
      ending_balance: 0,
      pre_payment_credit_notes_amount: 0,
      post_payment_credit_notes_amount: 0,
      discounts: [discount],
      total_discount_amounts: [{ amount: 4000, discount: "di_annual" }],
      lines: {
        has_more: false,
        data: [
          {
            id: "il_annual",
            invoice: "in_first",
            currency: "usd",
            livemode: false,
            subtotal: 10000,
            quantity: 1,
            pricing: { price_details: { price: "price_annual" } },
            parent: {
              subscription_item_details: {
                subscription: "sub_annual",
                subscription_item: "si_annual",
                proration: false,
              },
            },
            period: { start: now / 1000, end },
            discount_amounts: [{ amount: 4000, discount: "di_annual" }],
            pretax_credit_amounts: [],
          },
        ],
      },
    };
    const subscription = {
      id: "sub_annual",
      status: "active",
      livemode: false,
      customer: "cus_intro",
      metadata: {
        intro_offer_id: "basic_annual_intro_v1",
        intro_offer_coupon_id: "coupon_annual",
        intro_offer_portal_configuration_id: "bpc_intro",
      },
      discounts: [],
      latest_invoice: "in_first",
      items: {
        data: [
          {
            id: "si_annual",
            price,
            quantity: 1,
            discounts: [],
            current_period_start: now / 1000,
            current_period_end: end,
          },
        ],
      },
    };
    const stripe = {
      ...fixture().stripe,
      invoices: { retrieve: jest.fn(async () => invoice) },
      subscriptions: {
        list: jest.fn(async () => ({ data: [subscription], has_more: false })),
      },
    };
    return {
      invoice,
      subscription,
      stripe,
      client: stripe as unknown as StripeClient,
      native: subscription as unknown as StripeSubscription,
    };
  }
  test.each([true, false])(
    "native annual portal configuration follows actual unconsumed discount: %s",
    async (unconsumed) => {
      resetMockStore();
      const f = annualInvoiceFixture();
      const guildId = "111111111111111111";
      Object.assign(f.subscription.metadata, { guild_id: guildId });
      if (unconsumed)
        Object.assign(f.subscription, { discounts: f.invoice.discounts });
      Object.assign(f.stripe.subscriptions, {
        retrieve: jest.fn(async () => f.subscription),
      });
      Object.assign(f.stripe, {
        customers: {
          retrieve: jest.fn(async () => ({
            id: "cus_intro",
            metadata: { discord_id: "payer" },
          })),
        },
      });
      const sessions = {
        create: jest.fn(async () => ({
          url: "https://billing.stripe.com/manage",
        })),
      };
      Object.assign(f.stripe.billingPortal, { sessions });
      getMockStore().subscriptions.set(guildId, {
        guildId,
        tier: "basic",
        status: "active",
        subscriptionType: "stripe",
        stripeCustomerId: "cus_intro",
        stripeSubscriptionId: f.subscription.id,
        startDate: "2026-10-12",
      });
      await expect(
        createPortalSession({
          stripe: f.client,
          user: { id: "payer" },
          guildId,
        }),
      ).resolves.toContain("billing.stripe.com");
      expect(sessions.create).toHaveBeenCalledWith(
        expect.objectContaining({ configuration: "bpc_intro" }),
      );
    },
  );
  test("expanded invoice reference is read with native discount expansion", async () => {
    const f = annualInvoiceFixture();
    Object.assign(f.subscription, { latest_invoice: f.invoice });
    await expect(
      getProviderSubscriptionDetails(f.client, f.native),
    ).resolves.toMatchObject({ firstYearPayment: { status: "available" } });
    expect(f.stripe.invoices.retrieve).toHaveBeenCalledWith("in_first", {
      expand: ["discounts.source.coupon"],
    });
  });
  function regularRenewalFixture() {
    const f = annualInvoiceFixture();
    f.invoice.id = "in_renewal";
    f.subscription.latest_invoice = "in_renewal";
    f.invoice.billing_reason = "subscription_cycle";
    f.invoice.discounts = [];
    f.invoice.total_discount_amounts = [];
    f.invoice.total_excluding_tax = 10000;
    f.invoice.total = 10000;
    f.invoice.amount_paid = 10000;
    const line = f.invoice.lines.data[0];
    line.invoice = "in_renewal";
    line.discount_amounts = [];
    line.period = {
      start: line.period.end,
      end: line.period.end + 366 * 86400,
    };
    f.subscription.items.data[0].current_period_start = line.period.start;
    f.subscription.items.data[0].current_period_end = line.period.end;
    return f;
  }
  test("a verified regular annual renewal is not unavailable first-year evidence", async () => {
    const f = regularRenewalFixture();
    await expect(
      getProviderSubscriptionDetails(f.client, f.native),
    ).resolves.toMatchObject({
      status: "available",
      unitAmount: 10000,
      discountedUnitAmount: null,
      firstYearPayment: null,
    });
    expect(f.stripe.coupons.retrieve).not.toHaveBeenCalled();
  });
  test.each(["customer", "subscription", "price", "period"])(
    "a mismatched regular-cycle %s cannot hide unavailable evidence",
    async (kind) => {
      const f = regularRenewalFixture();
      if (kind === "customer") f.invoice.customer = "cus_other";
      if (kind === "subscription")
        f.invoice.parent.subscription_details.subscription = "sub_other";
      if (kind === "price")
        f.invoice.lines.data[0].pricing.price_details.price = "price_other";
      if (kind === "period") f.invoice.lines.data[0].period.end += 86400;
      await expect(
        getProviderSubscriptionDetails(f.client, f.native),
      ).resolves.toMatchObject({
        status: "available",
        firstYearPayment: { status: "unavailable" },
      });
    },
  );
  test.each([
    { interval: "month", count: 3 },
    { interval: "year", count: 2 },
  ])(
    "does not label a $count-$interval price as one standard interval",
    async ({ interval, count }) => {
      const f = annualInvoiceFixture();
      f.subscription.items.data[0].price.recurring.interval = interval;
      f.subscription.items.data[0].price.recurring.interval_count = count;
      await expect(
        getProviderSubscriptionDetails(f.client, f.native),
      ).resolves.toEqual({ status: "unavailable" });
      expect(f.stripe.invoices.retrieve).not.toHaveBeenCalled();
    },
  );

  test("string invoice retains paid first-year subtotal and actual tax-inclusive payment after coupon is consumed", async () => {
    const f = annualInvoiceFixture();
    await expect(
      getProviderSubscriptionDetails(f.client, f.native),
    ).resolves.toMatchObject({
      status: "available",
      unitAmount: 10000,
      discountedUnitAmount: null,
      planChangesRestricted: false,
      firstYearPayment: {
        status: "available",
        currency: "usd",
        discountedSubtotal: 6000,
        amountPaid: 6420,
        periodStartsAt: "2026-10-12T12:00:00.000Z",
        periodEndsAt: "2027-10-12T12:00:00.000Z",
      },
    });
  });

  test("expanded customer, subscription, price and discount references verify a leap-year term", async () => {
    const f = annualInvoiceFixture();
    const line = f.invoice.lines.data[0];
    const item = f.subscription.items.data[0];
    const discount = f.invoice.discounts[0];
    Object.assign(f.invoice, { customer: { id: f.subscription.customer } });
    Object.assign(f.invoice.parent.subscription_details, {
      subscription: { id: f.subscription.id },
    });
    Object.assign(line.pricing.price_details, { price: item.price });
    Object.assign(line.discount_amounts[0], { discount });
    Object.assign(f.invoice.total_discount_amounts[0], { discount });
    line.period.start = item.current_period_start =
      Date.parse("2027-10-12T12:00:00Z") / 1000;
    line.period.end = item.current_period_end =
      Date.parse("2028-10-12T12:00:00Z") / 1000;

    await expect(
      getProviderSubscriptionDetails(f.client, f.native),
    ).resolves.toMatchObject({
      firstYearPayment: {
        status: "available",
        discountedSubtotal: 6000,
        amountPaid: 6420,
        periodStartsAt: "2027-10-12T12:00:00.000Z",
        periodEndsAt: "2028-10-12T12:00:00.000Z",
      },
    });
  });

  type InvoiceFixture = ReturnType<typeof annualInvoiceFixture>;
  const invalidEvidence: [string, (fixture: InvoiceFixture) => void][] = [
    [
      "unpaid",
      ({ invoice }) => {
        invoice.status = "open";
      },
    ],
    [
      "other subscription",
      ({ invoice }) => {
        invoice.parent.subscription_details.subscription = "sub_other";
      },
    ],
    [
      "wrong price",
      ({ invoice }) => {
        invoice.lines.data[0].pricing.price_details.price = "price_other";
      },
    ],
    [
      "proration",
      ({ invoice }) => {
        invoice.lines.data[0].parent.subscription_item_details.proration = true;
      },
    ],
    [
      "missing discount",
      ({ invoice }) => {
        invoice.discounts = [];
      },
    ],
    [
      "multiple lines",
      ({ invoice }) => {
        invoice.lines.has_more = true;
      },
    ],
    [
      "credit",
      ({ invoice }) => {
        invoice.starting_balance = -100;
      },
    ],
    [
      "other period",
      ({ invoice }) => {
        invoice.lines.data[0].period.end += 86400;
      },
    ],
    [
      "inaccessible",
      ({ stripe }) => {
        stripe.invoices.retrieve.mockRejectedValue(new Error("offline"));
      },
    ],
    [
      "wrong invoice",
      ({ invoice }) => {
        invoice.id = "in_other";
      },
    ],
    [
      "wrong customer",
      ({ invoice }) => {
        invoice.customer = "cus_other";
      },
    ],
    [
      "mixed provider modes",
      ({ invoice }) => {
        invoice.livemode = true;
      },
    ],
    [
      "wrong invoice subtotal",
      ({ invoice }) => {
        invoice.subtotal -= 1;
      },
    ],
    [
      "wrong discounted subtotal",
      ({ invoice }) => {
        invoice.total_excluding_tax += 1;
      },
    ],
    [
      "fractional payment",
      ({ invoice }) => {
        invoice.amount_paid = invoice.total = 6420.5;
      },
    ],
    [
      "payment below the discounted subtotal",
      ({ invoice }) => {
        invoice.amount_paid = invoice.total = 5999;
      },
    ],
    [
      "incorrect paid total",
      ({ invoice }) => {
        invoice.amount_paid -= 1;
      },
    ],
    [
      "remaining balance",
      ({ invoice }) => {
        invoice.amount_remaining = 1;
      },
    ],
    [
      "ending credit",
      ({ invoice }) => {
        invoice.ending_balance = -1;
      },
    ],
    [
      "pre-payment credit note",
      ({ invoice }) => {
        invoice.pre_payment_credit_notes_amount = 1;
      },
    ],
    [
      "post-payment credit note",
      ({ invoice }) => {
        invoice.post_payment_credit_notes_amount = 1;
      },
    ],
    [
      "wrong line owner",
      ({ invoice }) => {
        invoice.lines.data[0].parent.subscription_item_details.subscription_item =
          "si_other";
      },
    ],
    [
      "wrong line quantity",
      ({ invoice }) => {
        invoice.lines.data[0].quantity = 2;
      },
    ],
    [
      "nonannual price",
      ({ subscription }) => {
        subscription.items.data[0].price.recurring.interval = "month";
      },
    ],
    [
      "metered price",
      ({ subscription }) => {
        subscription.items.data[0].price.recurring.usage_type = "metered";
      },
    ],
    [
      "short first term",
      ({ invoice, subscription }) => {
        invoice.lines.data[0].period.end -= 86400;
        subscription.items.data[0].current_period_end -= 86400;
      },
    ],
    [
      "wrong coupon",
      ({ invoice }) => {
        invoice.discounts[0].source.coupon.id = "coupon_other";
      },
    ],
    [
      "recurring coupon",
      ({ invoice }) => {
        invoice.discounts[0].source.coupon.duration = "repeating";
      },
    ],
    [
      "incorrect coupon percentage",
      ({ invoice }) => {
        invoice.discounts[0].source.coupon.percent_off = 39;
      },
    ],
    [
      "promotion code discount",
      ({ invoice }) => {
        Object.assign(invoice.discounts[0], { promotion_code: "promo_other" });
      },
    ],
    [
      "mismatched line discount",
      ({ invoice }) => {
        invoice.lines.data[0].discount_amounts[0].discount = "di_other";
      },
    ],
    [
      "wrong line discount amount",
      ({ invoice }) => {
        invoice.lines.data[0].discount_amounts[0].amount -= 1;
      },
    ],
    [
      "mismatched invoice discount",
      ({ invoice }) => {
        invoice.total_discount_amounts[0].discount = "di_other";
      },
    ],
    [
      "wrong invoice discount amount",
      ({ invoice }) => {
        invoice.total_discount_amounts[0].amount -= 1;
      },
    ],
    [
      "unrelated pretax credit",
      ({ invoice }) => {
        Object.assign(invoice.lines.data[0], {
          pretax_credit_amounts: [{ type: "credit_balance_transaction" }],
        });
      },
    ],
  ];
  test.each(invalidEvidence)(
    "%s cannot fabricate paid first-year detail or restrict consumed portal",
    async (_kind, alter) => {
      const f = annualInvoiceFixture();
      alter(f);
      await expect(
        getProviderSubscriptionDetails(f.client, f.native),
      ).resolves.toMatchObject({
        status: "available",
        unitAmount: 10000,
        firstYearPayment: { status: "unavailable" },
        planChangesRestricted: false,
      });
    },
  );
});
