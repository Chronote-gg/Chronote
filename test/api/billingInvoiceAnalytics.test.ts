/** @jest-environment node */

import { describe, expect, jest, test } from "@jest/globals";
import {
  failedInvoiceEvent,
  mockRenewalTracking,
  setupWebhookRoutes,
} from "./billingWebhookSetup";
import { getStripeWebhookRepository } from "../../src/repositories/stripeWebhookRepository";
import { getSubscriptionRepository } from "../../src/repositories/subscriptionRepository";
import { getMockStore } from "../../src/repositories/mockStore";
import * as entitlementService from "../../src/services/entitlementService";
import * as purchaseReconciliation from "../../src/services/purchaseReconciliation";
import type { StripeEvent } from "../../src/types/stripe";
import { captureEvent } from "../../src/services/analyticsService";
import {
  createServer,
  postWebhook,
  closeServer,
  createWebhookStripe as createStripe,
  guildId,
  basicPrice,
  activeStripeSubscription,
} from "../fixtures/billingWebhook";

mockRenewalTracking();

function invoiceDiscountFixture(variant: string) {
  const monthly = variant === "monthly";
  const amount = monthly ? 1000 : 10000;
  const reduction =
    variant === "renewal" ? 0 : variant === "other" ? 2000 : amount * 0.4;
  const price = {
    id: monthly ? "price_basic" : "price_annual",
    lookup_key: monthly ? "chronote_basic_monthly" : "chronote_basic_annual",
    unit_amount: amount,
    currency: "usd",
    recurring: { interval: monthly ? "month" : "year", interval_count: 1 },
    type: "recurring",
    billing_scheme: "per_unit",
    transform_quantity: null,
  };
  const discount = {
    id: "di_native",
    promotion_code: null,
    source: {
      coupon: {
        id: variant === "other" ? "coupon_other" : "coupon_intro",
        percent_off: variant === "other" ? 20 : 40,
        amount_off: null,
        currency: null,
        duration: monthly ? "repeating" : "once",
        duration_in_months: monthly ? 3 : null,
        livemode: false,
      },
    },
  };
  return { monthly, amount, reduction, price, discount };
}

function createInvoiceScenario(variant: string) {
  const { monthly, amount, reduction, price, discount } =
    invoiceDiscountFixture(variant);
  const invoice = {
    id: "in_old_initial",
    status: "paid",
    amount_paid: amount - reduction,
    amount_remaining: 0,
    total: amount - reduction,
    subtotal: amount,
    total_excluding_tax: amount - reduction,
    starting_balance: 0,
    ending_balance: 0,
    pre_payment_credit_notes_amount: 0,
    post_payment_credit_notes_amount: 0,
    currency: "usd",
    created: 1767225600,
    livemode: false,
    billing_reason:
      variant === "renewal" ? "subscription_cycle" : "subscription_create",
    customer: "cus_basic",
    parent: {
      subscription_details: {
        subscription: "sub_basic",
        metadata: { guild_id: guildId },
      },
    },
    discounts: reduction
      ? [
          variant === "string" || variant === "lookup_failure"
            ? "di_native"
            : discount,
        ]
      : [],
    total_discount_amounts: reduction
      ? [{ amount: reduction, discount: "di_native" }]
      : [],
    lines: {
      has_more: variant === "ambiguous",
      data: [
        {
          id: "il_one",
          amount,
          subtotal: amount,
          invoice: "in_old_initial",
          currency: "usd",
          quantity: 1,
          parent: {
            subscription_item_details: {
              subscription: "sub_basic",
              subscription_item: "si_old",
              proration: false,
            },
          },
          pricing: { price_details: { price } },
          discount_amounts: reduction
            ? [{ amount: reduction, discount: "di_native" }]
            : [],
        },
      ],
    },
  };
  if (variant === "missing")
    Object.assign(invoice, { total_excluding_tax: null });
  if (variant === "tax")
    Object.assign(invoice, { amount_paid: 6420, total: 6420 });
  if (variant === "mismatch") invoice.total_discount_amounts[0].amount = 3999;
  const event = {
    id: "evt_old_initial",
    type: "invoice.payment_succeeded",
    data: { object: invoice },
  } as unknown as StripeEvent;
  const subscription = {
    ...activeStripeSubscription,
    latest_invoice: "in_new_renewal",
    discounts: [],
    metadata: {
      guild_id: guildId,
      discord_id: "payer-1",
      intro_offer_id: monthly ? "basic_intro_v1" : "basic_annual_intro_v1",
      intro_offer_coupon_id: "coupon_intro",
      purchase_promo_present: "true",
    },
  };
  const stripe = createStripe(
    event,
    jest.fn(async () => subscription),
  );
  if (variant === "price_lookup_failure") {
    Object.assign(invoice.lines.data[0].pricing.price_details, {
      price: "price_annual",
    });
    jest
      .mocked(stripe.prices.retrieve)
      .mockRejectedValue(new Error("native price unavailable"));
  }
  if (variant === "coupon_lookup_failure") {
    Object.assign(discount.source, { coupon: "coupon_intro" });
    Object.assign(stripe, {
      coupons: {
        retrieve: jest.fn(async () => {
          throw new Error("native coupon unavailable");
        }),
      },
    });
  }
  const retrieveInvoice = jest.fn<
    (
      invoiceId: string,
      options: { expand: string[] },
    ) => Promise<typeof invoice>
  >(async () => {
    if (variant === "lookup_failure") throw new Error("native unavailable");
    return { ...invoice, discounts: [discount] };
  });
  Object.assign(stripe, { invoices: { retrieve: retrieveInvoice } });
  return { stripe, event, invoice, monthly, retrieveInvoice };
}

function createActiveInvoiceServer(event: StripeEvent) {
  return createServer(
    createStripe(
      event,
      jest.fn(async () => activeStripeSubscription),
    ),
  );
}

describe("billing webhook routes", () => {
  setupWebhookRoutes();

  test.each([
    ["annual", "intro_discounted"],
    ["tax", "intro_discounted"],
    ["monthly", "intro_discounted"],
    ["renewal", "regular_price"],
    ["other", "other_discount"],
    ["string", "intro_discounted"],
    ["lookup_failure", "unknown"],
    ["price_lookup_failure", "unknown"],
    ["coupon_lookup_failure", "unknown"],
    ["ambiguous", "unknown"],
    ["missing", "unknown"],
    ["mismatch", "unknown"],
  ])(
    "classifies actual %s invoice independently of current annual cohort/period",
    async (variant, category) => {
      const { stripe, event, invoice, monthly, retrieveInvoice } =
        createInvoiceScenario(variant);
      const { server, baseUrl } = createServer(stripe);
      try {
        if (variant === "annual") {
          // A later renewal arrives first, then the consumed initial invoice.
          Object.assign(event, {
            id: "evt_later_renewal",
            data: {
              object: {
                ...invoice,
                id: "in_later_renewal",
                billing_reason: "subscription_cycle",
                amount_paid: 10000,
                total: 10000,
                total_excluding_tax: 10000,
                discounts: [],
                total_discount_amounts: [],
                lines: {
                  has_more: false,
                  data: [
                    {
                      ...invoice.lines.data[0],
                      invoice: "in_later_renewal",
                      discount_amounts: [],
                    },
                  ],
                },
              },
            },
          });
          expect((await postWebhook(baseUrl)).statusCode).toBe(200);
          expect(captureEvent).toHaveBeenCalledWith(
            "billing_entitlement_saved",
            expect.objectContaining({
              properties: expect.objectContaining({
                invoice_price: "regular_price",
                billing_kind: "renewal",
                offer: "basic_annual_intro_v1",
              }),
            }),
          );
          jest.mocked(captureEvent).mockClear();
          Object.assign(event, {
            id: "evt_old_initial",
            data: { object: invoice },
          });
        }
        expect((await postWebhook(baseUrl)).statusCode).toBe(200);
        expect(await getSubscriptionRepository().get(guildId)).toMatchObject({
          status: "active",
          tier: "basic",
        });
        expect(captureEvent).toHaveBeenCalledWith(
          "billing_entitlement_saved",
          expect.objectContaining({
            properties: expect.objectContaining({
              offer: monthly ? "basic_intro_v1" : "basic_annual_intro_v1",
              invoice_price: category,
              promo_present: true,
            }),
          }),
        );
        if (variant === "string" || variant === "lookup_failure")
          expect(retrieveInvoice).toHaveBeenCalledWith("in_old_initial", {
            expand: ["discounts.source.coupon"],
          });
        expect(
          await getStripeWebhookRepository().get("paid_invoice:in_old_initial"),
        ).toBeDefined();
        event.id = "evt_reordered_duplicate";
        expect((await postWebhook(baseUrl)).statusCode).toBe(200);
        expect(captureEvent).toHaveBeenCalledTimes(1);
        expect(
          JSON.stringify(jest.mocked(captureEvent).mock.calls),
        ).not.toMatch(
          /in_old_initial|coupon_intro|di_native|sub_basic|cus_basic/,
        );
      } finally {
        await closeServer(server);
      }
    },
  );
  test.each([
    ["subscription_create", "initial_purchase"],
    ["subscription_cycle", "renewal"],
    ["subscription_update", "plan_change"],
  ])(
    "records %s only after paid invoice and saved active access",
    async (billingReason, kind) => {
      const event = {
        id: `evt_paid_${billingReason}`,
        type: "invoice.payment_succeeded",
        data: {
          object: {
            id: "in_paid",
            status: "paid",
            amount_paid: 1000,
            currency: "usd",
            created: 1767225600,
            billing_reason: billingReason,
            lines: {
              data: [
                {
                  amount: 1000,
                  pricing: {
                    price_details: {
                      price:
                        billingReason === "subscription_cycle"
                          ? "price_basic"
                          : { ...basicPrice, recurring: { interval: "month" } },
                    },
                  },
                },
              ],
            },
            customer: "cus_basic",
            parent: {
              subscription_details: {
                subscription: "sub_basic",
                metadata: { guild_id: guildId },
              },
            },
          },
        },
      } as unknown as StripeEvent;
      const subscription = {
        ...activeStripeSubscription,
        items: {
          data: [
            {
              price: {
                id: "price_pro",
                lookup_key: "chronote_pro_annual",
                recurring: { interval: "year" },
              },
            },
          ],
        },
        metadata: {
          guild_id: guildId,
          discord_id: "payer-1",
          purchase_source: "discord_notes",
          promo_code: "PRIVATE",
          recording_limit_type: "weekly_recording",
          recording_limit_surface: "manual_start",
        },
      };
      const { server, baseUrl } = createServer(
        createStripe(
          event,
          jest.fn(async () => subscription),
        ),
      );
      try {
        expect((await postWebhook(baseUrl)).statusCode).toBe(200);
        expect(await getSubscriptionRepository().get(guildId)).toMatchObject({
          status: "active",
          tier: "pro",
        });
        expect(captureEvent).toHaveBeenCalledTimes(1);
        expect(captureEvent).toHaveBeenCalledWith(
          "billing_entitlement_saved",
          expect.objectContaining({
            userId: "payer-1",
            guildId,
            properties: expect.objectContaining({
              billing_kind: kind,
              source: "discord_notes",
              tier: "basic",
              interval: "month",
              promo_present: true,
              limit_type: "weekly_recording",
              limit_surface: "manual_start",
            }),
          }),
        );
        expect(
          JSON.stringify(jest.mocked(captureEvent).mock.calls),
        ).not.toMatch(/in_paid|sub_basic|cus_basic|PRIVATE/);
        expect((await postWebhook(baseUrl)).statusCode).toBe(200);
        event.id = "evt_second_notification_for_same_invoice";
        expect((await postWebhook(baseUrl)).statusCode).toBe(200);
        expect(captureEvent).toHaveBeenCalledTimes(1);
      } finally {
        await closeServer(server);
      }
    },
  );

  test("invoice.paid reconciles credit-covered access without a positive-payment analytics event", async () => {
    const event = {
      id: "evt_credit_invoice_paid",
      type: "invoice.paid",
      data: {
        object: {
          id: "in_credit_paid",
          status: "paid",
          amount_paid: 0,
          currency: "usd",
          created: 1767225600,
          billing_reason: "subscription_create",
          customer: "cus_basic",
          parent: {
            subscription_details: {
              subscription: "sub_basic",
              metadata: { guild_id: guildId },
            },
          },
        },
      },
    } as unknown as StripeEvent;
    const { server, baseUrl } = createActiveInvoiceServer(event);
    try {
      expect((await postWebhook(baseUrl)).statusCode).toBe(200);
      expect(await getSubscriptionRepository().get(guildId)).toMatchObject({
        status: "active",
        tier: "basic",
        stripeSubscriptionId: "sub_basic",
      });
      expect(
        getMockStore().paymentTransactions.get("in_credit_paid"),
      ).toMatchObject({ amount: 0, status: "paid" });
      expect(captureEvent).not.toHaveBeenCalled();
      expect((await postWebhook(baseUrl)).statusCode).toBe(200);
      expect(captureEvent).not.toHaveBeenCalled();
    } finally {
      await closeServer(server);
    }
  });
  test("acknowledges saved paid access when analytics qualification fails", async () => {
    const failed = failedInvoiceEvent();
    const event = {
      ...failed,
      id: "evt_paid_qualification_failure",
      type: "invoice.payment_succeeded",
      data: {
        object: {
          ...failed.data.object,
          id: "in_paid_qualification_failure",
          status: "paid",
          amount_paid: 1000,
        },
      },
    } as unknown as StripeEvent;
    const qualification = jest
      .spyOn(entitlementService, "getBestActiveEntitlementGrantForGuild")
      .mockRejectedValueOnce(new Error("analytics qualification unavailable"));
    const { server, baseUrl } = createActiveInvoiceServer(event);
    try {
      expect((await postWebhook(baseUrl)).statusCode).toBe(200);
      expect(await getSubscriptionRepository().get(guildId)).toMatchObject({
        status: "active",
        tier: "basic",
      });
      expect(await getStripeWebhookRepository().get(event.id)).toBeDefined();
      expect(
        await getStripeWebhookRepository().get(
          "paid_invoice:in_paid_qualification_failure",
        ),
      ).toBeUndefined();
      expect(captureEvent).not.toHaveBeenCalled();
      expect((await postWebhook(baseUrl)).statusCode).toBe(200);
      expect(captureEvent).not.toHaveBeenCalled();
    } finally {
      qualification.mockRestore();
      await closeServer(server);
    }
  });

  test.each([
    "trialing",
    "past_due",
    "zero",
    "write_failed",
    "opt_out",
    "attempt_opt_out",
    "analytics_lookup_failed",
  ])("does not capture a paid outcome for %s", async (state) => {
    const event = {
      id: "evt_not_paid",
      type: "invoice.payment_succeeded",
      data: {
        object: {
          id: "in_not_paid",
          status: "paid",
          amount_paid: state === "zero" ? 0 : 1000,
          currency: "usd",
          created: 1767225600,
          billing_reason: "subscription_create",
          parent: {
            subscription_details: {
              subscription: "sub_basic",
              metadata: { guild_id: guildId },
            },
          },
        },
      },
    } as unknown as StripeEvent;
    const spy =
      state === "write_failed"
        ? jest
            .spyOn(getSubscriptionRepository(), "compareAndWrite")
            .mockRejectedValueOnce(new Error("write failed"))
        : state === "analytics_lookup_failed"
          ? jest
              .spyOn(purchaseReconciliation, "isPurchaseAnalyticsOptedOut")
              .mockRejectedValueOnce(new Error("analytics lookup failed"))
          : undefined;
    if (state === "attempt_opt_out")
      getMockStore().purchaseAttempts.set(guildId, {
        guildId,
        attemptId: "attempt_opt_out",
        revision: "revision",
        payerId: "payer",
        mode: "test",
        fingerprint: "synthetic",
        createdAt: Date.now(),
        state: "completed",
        checkout: {},
        customerId: "cus_basic",
        subscriptionId: "sub_basic",
        analyticsOptOut: true,
      });
    const { server, baseUrl } = createServer(
      createStripe(
        event,
        jest.fn(async () => ({
          ...activeStripeSubscription,
          status:
            state === "trialing" || state === "past_due" ? state : "active",
          metadata: {
            guild_id: guildId,
            ...(state === "opt_out" ? { analytics_opt_out: "true" } : {}),
            ...(state === "attempt_opt_out"
              ? { discord_id: "payer", purchase_attempt_id: "attempt_opt_out" }
              : {}),
          },
        })),
      ),
    );
    try {
      expect((await postWebhook(baseUrl)).statusCode).toBe(
        state === "write_failed" ? 500 : 200,
      );
      expect(captureEvent).not.toHaveBeenCalled();
      if (state === "attempt_opt_out") {
        expect(getMockStore().purchaseAttempts.get(guildId)).toMatchObject({
          analyticsOptOut: true,
          state: "completed",
        });
      }
      if (state === "attempt_opt_out" || state === "analytics_lookup_failed") {
        expect(await getSubscriptionRepository().get(guildId)).toMatchObject({
          status: "active",
          stripeSubscriptionId: "sub_basic",
        });
        expect(
          getMockStore().stripeWebhookEvents.has("paid_invoice:in_not_paid"),
        ).toBe(false);
      }
    } finally {
      spy?.mockRestore();
      await closeServer(server);
    }
  });
});
