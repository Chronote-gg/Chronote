import type { inferRouterInputs } from "@trpc/server";
import type { AppRouter } from "../../trpc/router";
import type {
  BasicIntroOffer,
  BillingInterval,
  ExpectedIntroOffer,
  IntroOfferChoice,
  PaidTier,
} from "../../types/pricing";
import {
  recordingLimitAnalytics,
  type RecordingLimitContext,
} from "../../utils/purchaseAnalytics";
import { track, isDoNotTrackEnabled } from "../services/analytics";

export type CheckoutRequest =
  inferRouterInputs<AppRouter>["billing"]["checkout"];

export function prepareBillingCheckout({
  serverId,
  tier,
  interval,
  promotionCode,
  offer,
  offerChoice,
  displayedOffer,
  source,
  limitContext,
}: {
  serverId: string;
  tier: PaidTier;
  interval: BillingInterval;
  promotionCode: string | undefined;
  offer: BasicIntroOffer;
  offerChoice: IntroOfferChoice;
  displayedOffer: ExpectedIntroOffer;
  source: CheckoutRequest["source"];
  limitContext: RecordingLimitContext | undefined;
}): CheckoutRequest {
  track("upgrade_plan_clicked", {
    guild_id: serverId,
    tier,
    interval,
    source,
    ...recordingLimitAnalytics(limitContext ?? {}),
    promo_present: Boolean(promotionCode),
    offer: tier === "basic" ? displayedOffer : "none",
    event_version: 1,
  });

  const automaticOffer =
    tier === "basic" &&
    offer.status === "available" &&
    offerChoice === "automatic";
  const promo = promotionCode || undefined;
  return {
    serverId,
    tier,
    interval,
    promotionCode: automaticOffer ? undefined : promo,
    savedPromotionCode: promo,
    expectedOffer: automaticOffer ? offer.id : "none",
    offerChoice,
    source,
    ...limitContext,
    ...(isDoNotTrackEnabled() ? { analyticsDisabled: true } : {}),
  };
}
