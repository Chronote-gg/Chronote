import { CONFIG_KEYS } from "../../src/config/keys";
import { getGlobalConfigValues } from "../../src/services/appConfigService";
import { config } from "../../src/services/configService";
import { getGuildLimits } from "../../src/services/subscriptionService";

jest.mock("../../src/services/appConfigService", () => ({
  getGlobalConfigValues: jest.fn(),
}));

const pilotGuild = "100000000000000001";
const outsideGuild = "100000000000000003";
const key = CONFIG_KEYS.features.fourHourMeetingGuilds;
const appConfig = jest.mocked(getGlobalConfigValues);
const originalTier = config.subscription.forceTier;

afterEach(() => {
  config.subscription.forceTier = originalTier;
  appConfig.mockReset();
});

test.each([
  ["pro", pilotGuild, 240],
  ["pro", outsideGuild, 120],
  ["basic", pilotGuild, 240],
  ["basic", outsideGuild, 120],
  ["free", pilotGuild, 90],
] as const)(
  "the pilot resolves %s server %s to %i minutes",
  async (tier, guild, minutes) => {
    config.subscription.forceTier = tier;
    appConfig.mockResolvedValue({
      [key]: ` ${pilotGuild},\n100000000000000002 `,
    });
    const { limits } = await getGuildLimits(guild);
    expect(limits.maxMeetingDurationMs).toBe(minutes * 60_000);
    if (tier === "basic") expect(limits.maxMeetingMinutesRolling).toBe(20 * 60);
  },
);

test("an unavailable configuration leaves the normal Pro duration available", async () => {
  config.subscription.forceTier = "pro";
  appConfig.mockRejectedValue(new Error("Unavailable"));
  expect((await getGuildLimits(pilotGuild)).limits.maxMeetingDurationMs).toBe(
    120 * 60_000,
  );
});
