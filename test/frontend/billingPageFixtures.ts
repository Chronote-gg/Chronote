import { guildState } from "./testUtils";
import { billingCheckoutMutation, setPricingQuery } from "./mocks/trpc";

export function selectManagedBillingGuild() {
  guildState.selectedGuildId = "g1";
  guildState.guilds = [{ id: "g1", name: "Guild One", canManage: true }];
}

export function mockMonthlyCheckoutRejection() {
  setPricingQuery({
    data: {
      plans: [
        {
          tier: "basic",
          interval: "month",
          priceId: "basic",
          unitAmount: 1000,
          currency: "usd",
        },
        {
          tier: "pro",
          interval: "month",
          priceId: "pro",
          unitAmount: 2400,
          currency: "usd",
        },
      ],
    },
  });
  billingCheckoutMutation.mutateAsync.mockRejectedValue(
    new Error("Controlled provider rejection"),
  );
}
