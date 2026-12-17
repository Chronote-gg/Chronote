import type { RenewalRecovery } from "../../src/types/renewalRecovery";

export function renewalWatchInput(): Extract<
  RenewalRecovery,
  { state: "watching" }
> {
  return {
    guildId: "999999999999999990",
    subscriptionId: "sub_owned",
    customerId: "cus_owned",
    payerId: "211750261922725888",
    mode: "test",
    revision: "r1",
    paid: {
      invoiceId: "in_paid",
      priceId: "price_pro",
      tier: "pro",
      interval: "year",
      periodStart: 1,
      periodEnd: 1000000,
    },
    scheduledOperationId: null,
    enforcementAccepted: false,
    state: "watching",
    nextCheckAt: 1000000,
  };
}
