import type { BillingChangeOperation } from "../../src/types/billingChange";
import type { StripeClient, StripeSubscription } from "../../src/types/stripe";
import { fundedInvoice, sourceSubscription } from "./renewalStripe";

export function billingChangeReadContext(
  stripe: StripeClient,
  operation: BillingChangeOperation,
  now = operation.createdAt,
) {
  return {
    stripe,
    guildId: operation.guildId,
    payerId: operation.payerId,
    now,
  };
}

export function paidChangeFundingInvoice(
  operation: Extract<BillingChangeOperation, { state: "applying" }>,
) {
  return {
    ...fundedInvoice,
    id: operation.funding.invoiceId,
    parent: null,
    customer: operation.source.customerId,
    total: 900,
    amount_due: 900,
    amount_paid: 900,
    amount_remaining: 0,
    starting_balance: 0,
    auto_advance: false,
    metadata: {
      guild_id: operation.guildId,
      chronote_change_operation: operation.operationId,
      chronote_invoice_role: "funding",
    },
  };
}

export function changeFundingLines() {
  return [
    {
      ...fundedInvoice.lines.data[0],
      amount: 1200,
      discount_amounts: [],
      metadata: { chronote_change_part: "target-service" },
    },
    {
      ...fundedInvoice.lines.data[0],
      amount: -300,
      discount_amounts: [],
      metadata: { chronote_change_part: "unused-service" },
    },
  ];
}

export function subscriptionWithChangedItem(
  operation: BillingChangeOperation,
  item: StripeSubscription["items"]["data"][number],
) {
  return {
    ...sourceSubscription,
    id: operation.source.subscriptionId,
    customer: operation.source.customerId,
    metadata: {
      guild_id: operation.guildId,
      chronote_change_operation: operation.operationId,
    },
    items: { ...sourceSubscription.items, data: [item] },
  };
}
