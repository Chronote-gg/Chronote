import { afterAll, afterEach, beforeEach, jest } from "@jest/globals";
import * as renewalRecoveryService from "../../src/services/renewalRecoveryService";
import { resetMockStore } from "../../src/repositories/mockStore";
import { config } from "../../src/services/configService";
import { clearGuildSubscriptionCache } from "../../src/services/subscriptionService";
import type { StripeEvent } from "../../src/types/stripe";
import { getSubscriptionRepository } from "../../src/repositories/subscriptionRepository";
import { createManualEntitlementGrant } from "../../src/services/entitlementService";
import type { GuildSubscription } from "../../src/types/db";
import {
  activeStripeSubscription,
  basicPrice,
  guildId,
} from "../fixtures/billingWebhook";

jest.mock("../../src/services/analyticsService", () => ({
  captureEvent: jest.fn(),
}));

const originalStripeConfig = { ...config.stripe };

export function mockRenewalTracking() {
  beforeEach(() => {
    jest
      .spyOn(renewalRecoveryService, "trackPaidRenewalPeriod")
      .mockResolvedValue();
  });
  afterEach(() => {
    jest.mocked(renewalRecoveryService.trackPaidRenewalPeriod).mockRestore();
  });
}

export function resetWebhookState() {
  resetMockStore();
  clearGuildSubscriptionCache();
  config.stripe.secretKey = "sk_test_billing";
  config.stripe.webhookSecret = "whsec_test_billing";
}

export function restoreStripeConfig() {
  Object.assign(config.stripe, originalStripeConfig);
}

export function setupWebhookRoutes() {
  beforeEach(() => {
    jest.clearAllMocks();
    resetWebhookState();
  });
  afterAll(restoreStripeConfig);
}

export function failedInvoiceEvent(): StripeEvent {
  return {
    id: "evt_invoice_failed",
    type: "invoice.payment_failed",
    data: {
      object: {
        id: "in_failed",
        created: 1_767_225_600,
        currency: "usd",
        status: "open",
        amount_paid: 0,
        customer: "cus_basic",
        default_payment_method: "pm_basic",
        next_payment_attempt: 1_767_312_000,
        livemode: false,
        discounts: [],
        metadata: {},
        parent: {
          subscription_details: {
            subscription: "sub_basic",
            metadata: { guild_id: guildId },
          },
        },
        lines: {
          data: [
            {
              pricing: {
                price_details: {
                  price: basicPrice,
                },
              },
            },
          ],
        },
      },
    },
  } as unknown as StripeEvent;
}

export function checkoutCompletedEvent(
  id: string,
  sessionId = "cs_complete",
  subscription = "sub_basic",
): StripeEvent {
  return {
    id,
    type: "checkout.session.completed",
    data: {
      object: {
        id: sessionId,
        subscription,
        metadata: { guild_id: guildId },
        payment_method_types: ["card"],
        customer: "cus_basic",
      },
    },
  } as unknown as StripeEvent;
}

export function proSubscription() {
  return {
    ...activeStripeSubscription,
    items: {
      data: [
        {
          ...activeStripeSubscription.items.data[0],
          price: { id: "price_pro", lookup_key: "chronote_pro_monthly" },
        },
      ],
    },
  };
}

export async function seedSubscription(
  stripeSubscriptionId: string,
  subscription: Pick<GuildSubscription, "tier" | "status" | "startDate">,
) {
  const repo = getSubscriptionRepository();
  await repo.write({
    guildId,
    subscriptionType: "stripe",
    ...subscription,
    stripeSubscriptionId,
  });
  return repo;
}

export function grantBasicAccess() {
  return createManualEntitlementGrant({
    guildId,
    tier: "basic",
    createdBy: "admin-1",
  });
}
