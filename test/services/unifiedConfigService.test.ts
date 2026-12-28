import { CONFIG_KEYS } from "../../src/config/keys";
import { getConfigEntry } from "../../src/config/registry";
import { coerceConfigValue } from "../../src/config/validation";
import {
  resolveGlobalConfigValues,
  resolveConfigSnapshot,
} from "../../src/services/unifiedConfigService";
import { getChronoteDemo } from "../../src/services/chronoteDemo";
import * as appConfigService from "../../src/services/appConfigService";
import { resolveModelChoicesByRole } from "../../src/services/modelChoiceService";
import { getConfigOverridesRepository } from "../../src/repositories/configOverridesRepository";
import { resetMockStore } from "../../src/repositories/mockStore";
import { setConfigOverrideForScope } from "../../src/services/configOverridesService";

describe("unifiedConfigService", () => {
  beforeEach(() => {
    resetMockStore();
  });

  test.each([
    {
      name: "allows premium transcription when experimental is off",
      tier: "pro",
      experimental: false,
    },
    {
      name: "enables premium transcription for pro with experimental on",
      tier: "pro",
      experimental: true,
    },
    {
      name: "allows premium transcription for non-pro tiers",
      tier: "basic",
      experimental: true,
    },
  ] as const)("$name", async ({ tier, experimental }) => {
    const guildId = "guild-1";
    const server = { scope: "server", guildId } as const;
    if (experimental) {
      await setConfigOverrideForScope(
        server,
        CONFIG_KEYS.features.experimental,
        true,
        "user-1",
      );
    }
    await setConfigOverrideForScope(
      server,
      CONFIG_KEYS.transcription.premiumEnabled,
      true,
      "user-1",
    );
    const snapshot = await resolveConfigSnapshot({ guildId, tier });
    const premium = snapshot.values[CONFIG_KEYS.transcription.premiumEnabled];
    expect(premium.value).toBe(true);
    expect(premium.gated).toBeFalsy();
  });

  const key = CONFIG_KEYS.meetings.sharingPolicy;
  test("reads a legacy public server sharing policy as server without changing the stored override", async () => {
    const row = {
      scopeId: "server#guild-1",
      configKey: key,
      value: "public",
      updatedAt: "2026-12-01T00:00:00Z",
      updatedBy: "user-1",
    };
    await getConfigOverridesRepository().write(row);
    const snapshot = await resolveConfigSnapshot({ guildId: "guild-1" });
    expect(snapshot.values[key]).toMatchObject({
      value: "server",
      source: "server",
    });
    expect(
      await getConfigOverridesRepository().listByScope(row.scopeId),
    ).toContainEqual(row);
  });
  test("reads a retired global public policy as server in settings and meeting snapshots", async () => {
    const read = jest
      .spyOn(appConfigService, "getGlobalConfigValues")
      .mockResolvedValue({ [key]: "public" });
    try {
      const snapshot = await resolveConfigSnapshot({ guildId: "guild-1" });
      const expected = { key, value: "server", source: "appconfig" };
      expect(snapshot.values[key]).toMatchObject(expected);
      expect(await resolveGlobalConfigValues()).toContainEqual(
        expect.objectContaining(expected),
      );
    } finally {
      read.mockRestore();
    }
  });
  test("rejects new public meeting sharing settings", () => {
    const entry = getConfigEntry(key);
    if (!entry) throw new Error("Missing sharing configuration");
    expect(coerceConfigValue(entry, "public").valid).toBe(false);
    expect(coerceConfigValue(entry, "off")).toMatchObject({
      value: "off",
      valid: true,
    });
  });

  test("keeps demo and retired pilot server IDs out of configuration snapshots", async () => {
    const retiredKey = "features.fourHourMeetingGuilds";
    const demo = {
      guildId: "200000000000000010",
      voiceChannelId: "200000000000000011",
      outputChannelId: "200000000000000012",
    };
    const readConfig = jest
      .spyOn(appConfigService, "getGlobalConfigValues")
      .mockResolvedValue({
        [CONFIG_KEYS.demo.channels]: JSON.stringify(demo),
        [retiredKey]: "200000000000000099",
      });
    try {
      await expect(getChronoteDemo()).resolves.toEqual(demo);
      const snapshot = await resolveConfigSnapshot({ guildId: "guild-1" });
      expect(snapshot.values[CONFIG_KEYS.demo.channels]).toBeUndefined();
      expect(snapshot.values[retiredKey]).toBeUndefined();
      expect(getConfigEntry(retiredKey)).toBeUndefined();
    } finally {
      readConfig.mockRestore();
    }
  });

  test("a retired global transcription model resolves to the default and ignores old server overrides", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.spyOn(appConfigService, "getGlobalConfigValues").mockResolvedValue({
      "models.transcription": "gpt-4o-mini-transcribe",
    });
    expect(await resolveGlobalConfigValues()).toContainEqual(
      expect.objectContaining({ value: "gpt-transcribe" }),
    );
    await expect(
      setConfigOverrideForScope(
        { scope: "server", guildId: "guild-1" },
        "models.transcription",
        "gpt-transcribe",
        "user-1",
      ),
    ).rejects.toThrow("Model choices can only be set in global configuration.");
    await getConfigOverridesRepository().write({
      scopeId: "server#guild-1",
      configKey: "models.transcription",
      value: "gpt-4o-transcribe",
      updatedAt: "2026-12-09T00:00:00.000Z",
      updatedBy: "user-1",
    });
    const snapshot = await resolveConfigSnapshot({ guildId: "guild-1" });
    expect(resolveModelChoicesByRole(snapshot).transcription).toBe(
      "gpt-transcribe",
    );
    expect(console.warn).toHaveBeenCalledTimes(1);
    jest.restoreAllMocks();
  });
});
