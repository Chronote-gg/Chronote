import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../trpc/router";

export type BillingData = inferRouterOutputs<AppRouter>["billing"]["me"];
type BillingHistory = Pick<
  BillingData,
  "status" | "stripeStatus" | "hasStripeBilling"
>;
export type TerminalSubscriptionStatus = "canceled" | "incomplete_expired";

export function isTerminalStripeHistory(data: BillingHistory): boolean {
  const status = data.stripeStatus ?? data.status;
  return (
    data.hasStripeBilling &&
    (status === "canceled" || status === "incomplete_expired")
  );
}
export function requiresStripeManagement(data: BillingHistory): boolean {
  return data.hasStripeBilling && !isTerminalStripeHistory(data);
}

export function hasRenewalRecovery(data: BillingData): boolean {
  return (data.renewalRecovery?.status ?? "none") !== "none";
}
