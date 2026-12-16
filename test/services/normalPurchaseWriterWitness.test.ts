/** @jest-environment node */
import { normalPurchaseWriterWitness } from "../../src/services/normalPurchaseWriterWitness";
import { writerInvoice } from "../fixtures/offerWriter";
import type { PurchaseAttempt } from "../../src/types/purchase";
const attempt: PurchaseAttempt = {
  guildId: "111111111111111111",
  attemptId: "op",
  revision: "r",
  payerId: "payer",
  mode: "test",
  fingerprint: "f",
  createdAt: 100,
  state: "open",
  customerId: "cus",
  checkout: { line_items: [{ price: "price", quantity: 1 }] },
};
const runtime = {
  taskArn: "arn:aws:ecs:us-east-1:123456789012:task/test/task-one",
  imageDigest: "sha256:" + "a".repeat(64),
};
const subscription = { id: "sub", customer: "cus", livemode: false };
function witness(invoice: ReturnType<typeof writerInvoice>) {
  return normalPurchaseWriterWitness(
    attempt,
    subscription,
    invoice as never,
    runtime,
  );
}

test("a regular initial paid purchase can witness the actual deployed writer without activating an introductory offer", () => {
  expect(witness(writerInvoice(attempt))).toEqual({
    ...runtime,
    writerVersion: "offer-ledger-v1",
    invoiceId: "in",
  });
});
test.each(["customer", "status", "billing_reason", "livemode"] as const)(
  "wrong initial invoice %s cannot witness deployment",
  (key) => {
    const other = {
      ...writerInvoice(attempt),
      [key]: key === "livemode" ? true : "other",
    };
    expect(witness(other)).toBeUndefined();
  },
);
test("a mismatched or prorated price line cannot witness normal first-purchase acceptance", () => {
  const other = writerInvoice(attempt);
  other.lines.data[0].pricing.price_details.price = "different";
  expect(witness(other)).toBeUndefined();
  const prorated = writerInvoice(attempt);
  prorated.lines.data[0].parent.subscription_item_details.proration = true;
  expect(witness(prorated)).toBeUndefined();
});
