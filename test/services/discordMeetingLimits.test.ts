import { config } from "../../src/services/configService";
import {
  getGuildLimits,
  getLimitsForTier,
} from "../../src/services/subscriptionService";

const originalTier = config.subscription.forceTier;

afterEach(() => {
  config.subscription.forceTier = originalTier;
});

test.each([
  ["free", 90, "90 minutes", 240],
  ["basic", 240, "4 hours", 1200],
  ["pro", 240, "4 hours", undefined],
] as const)(
  "%s has the same recording limits at meeting start and in plan comparisons",
  async (tier, minutes, label, weeklyMinutes) => {
    config.subscription.forceTier = tier;
    const { limits } = await getGuildLimits("guild-1");
    expect(limits).toEqual(getLimitsForTier(tier));
    expect(limits.maxMeetingDurationMs).toBe(minutes * 60_000);
    expect(limits.maxMeetingDurationPretty).toBe(label);
    expect(limits.maxMeetingMinutesRolling).toBe(weeklyMinutes);
  },
);
