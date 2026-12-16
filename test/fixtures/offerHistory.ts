import Stripe from "stripe";

export function historicalScanScope() {
  return {
    guildId: "111111111111111111",
    mode: "test" as const,
    accountId: "acct-owned",
    createdBefore: 1000,
  };
}

export function historicalInvoiceInventory(accountId: string) {
  const stripe = new Stripe("sk_test_unused");
  const account = jest
    .spyOn(stripe.accounts, "retrieve")
    .mockResolvedValue({ id: accountId } as never);
  const balance = jest
    .spyOn(stripe.balance, "retrieve")
    .mockResolvedValue({ livemode: false } as never);
  const list = jest
    .spyOn(stripe.invoices, "list")
    .mockResolvedValue({ data: [], has_more: false } as never);
  return { stripe, account, balance, list };
}
