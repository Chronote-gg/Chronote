import * as renewalPayer from "../../src/services/billingPayerService";
import * as renewalProvider from "../../src/services/renewalRecoveryProvider";
import type { renewalRecoveryFixture } from "./renewalRecoveryService";

export async function requireRenewalGrace(
  f: ReturnType<typeof renewalRecoveryFixture>,
) {
  const grace = await f.refresh();
  if (!grace || grace.state !== "grace") throw new Error("Expected grace");
  return grace;
}

export function mockPayerCancellation() {
  const payer = jest
    .spyOn(renewalPayer, "assertStripePayer")
    .mockResolvedValue();
  const provider = jest.spyOn(renewalProvider, "cancelUnpaidRenewal");
  return { payer, provider };
}
