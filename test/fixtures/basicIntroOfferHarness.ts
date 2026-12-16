import "./admittedApi";
import { testWriterImageDigest } from "./historyWriterBoundary";
import {
  introNow,
  introSettings,
  type introPurchaseFixture,
} from "./introOfferPurchase";
import { resetMockStore } from "../../src/repositories/mockStore";
import { config } from "../../src/services/configService";
import { clearGuildSubscriptionCache } from "../../src/services/subscriptionService";
import type { createCheckoutSession } from "../../src/services/billingService";
import type { PaidPlan } from "../../src/types/pricing";

jest.mock("../../src/services/ledgerWriterRuntime", () => ({
  readLedgerWriterRuntime: jest.fn(async () => ({
    taskArn: "arn:aws:ecs:us-east-1:123456789012:task/test/task-one",
    imageDigest: testWriterImageDigest,
  })),
}));
jest.mock("../../src/services/analyticsService", () => ({
  captureEvent: jest.fn(),
}));

export const monthlyIntroPlans: PaidPlan[] = [
  {
    tier: "basic",
    interval: "month",
    priceId: "price_basic",
    currency: "usd",
    unitAmount: 1000,
  },
];

export const emptyIntroSettings = {
  couponId: "",
  startsAt: "",
  enrollmentEndsAt: "",
  portalConfigurationId: "",
};

export function useIntroOfferLedger() {
  beforeEach(() => {
    config.stripe.introOfferLedgerEnabled = true;
  });
  afterEach(() => {
    Object.assign(config.stripe.basicIntroOffer, emptyIntroSettings);
    config.stripe.introOfferLedgerEnabled = false;
  });
}

export function setUpIntroCampaign({
  clearMocks = false,
  settings,
}: {
  clearMocks?: boolean;
  settings?: Partial<typeof config.stripe.basicIntroOffer>;
} = {}) {
  resetMockStore();
  clearGuildSubscriptionCache();
  if (clearMocks) jest.clearAllMocks();
  jest.useFakeTimers({ now: introNow });
  Object.assign(config.stripe.basicIntroOffer, introSettings, settings);
}

export function tearDownIntroCheckout() {
  jest.useRealTimers();
  config.subscription.forceTier = "";
  clearGuildSubscriptionCache();
}

type IntroRequest = ReturnType<typeof introPurchaseFixture>["request"];
type CheckoutInput = Parameters<typeof createCheckoutSession>[0];

export function monthlyIntroRequest(request: IntroRequest): CheckoutInput {
  return {
    ...request,
    expectedOffer: "basic_intro_v1",
    tier: "basic",
    interval: "month",
  };
}

export function monthlyProRequest(request: IntroRequest): CheckoutInput {
  return {
    ...request,
    priceId: "price_pro",
    tier: "pro",
    interval: "month",
  };
}

export function otherPromotionRequest(request: IntroRequest): CheckoutInput {
  return {
    ...request,
    promotionCodeId: "promo_other",
    promotionCode: "OTHER",
    offerChoice: "promotion",
    expectedOffer: "none",
  };
}

export function mockLostIntroCheckoutResponse(
  stripe: ReturnType<typeof introPurchaseFixture>["stripe"],
) {
  stripe.checkout.sessions.create.mockRejectedValueOnce(
    new Error("lost response"),
  );
}
