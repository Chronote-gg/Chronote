import { getConfigEntry } from "../../src/config/registry";
import { resolveMeetingRuntimeConfig } from "../../src/services/meetingConfigService";
import { resetMockStore } from "../../src/repositories/mockStore";
import { getGlobalConfigValues } from "../../src/services/appConfigService";
import { getConfigOverridesRepository } from "../../src/repositories/configOverridesRepository";

jest.mock("../../src/services/appConfigService", () => ({
  getGlobalConfigValues: jest.fn(async () => ({})),
}));

const resolve = () =>
  resolveMeetingRuntimeConfig({
    guildId: "guild-1",
    channelId: "channel-1",
    userId: "user-1",
  });

function storeServerSetting(
  configKey: string,
  value: unknown,
  updatedAt = "2026-11-01T00:00:00.000Z",
) {
  return getConfigOverridesRepository().write({
    scopeId: "server#guild-1",
    configKey,
    value,
    updatedAt,
    updatedBy: "admin",
  });
}

beforeEach(() => {
  resetMockStore();
  jest.mocked(getGlobalConfigValues).mockResolvedValue({});
});

it.each([undefined, "off", "shadow", "enforce"])(
  "enforces speech detection for new meetings with legacy global mode %s",
  async (mode) => {
    if (mode !== undefined) {
      jest
        .mocked(getGlobalConfigValues)
        .mockResolvedValue({ "transcription.speechDetection.mode": mode });
    }
    const resolved = await resolve();
    expect(resolved.transcription).toHaveProperty(
      "speechDetectionMode",
      "enforce",
    );
  },
);

it("does not expose a live speech detection setting", () => {
  expect(getConfigEntry("transcription.speechDetection.mode")).toBeUndefined();
});

it("enables fast finalization by default for new meetings", async () => {
  const { transcription } = await resolve();
  expect(transcription.fastFinalizationEnabled).toBe(true);
});

it("honors a server opting out of fast finalization", async () => {
  await storeServerSetting(
    "transcription.fastFinalization.enabled",
    false,
    "2026-12-04T00:00:00.000Z",
  );
  const { transcription } = await resolve();
  expect(transcription.fastFinalizationEnabled).toBe(false);
});

it("defaults the transcription language to auto detection", async () => {
  const resolved = await resolve();
  expect(resolved.transcription).toHaveProperty("language", "auto");
});

it("keeps a server's stored transcription language override", async () => {
  await storeServerSetting("transcription.language", "ja");
  const resolved = await resolve();
  expect(resolved.transcription).toHaveProperty("language", "ja");
});

it("ignores stored global and server values for settings that were removed", async () => {
  const removed = {
    "transcription.promptEcho.enabled": true,
    "transcription.vote.enabled": true,
    "transcription.finalPass.enabled": true,
    "models.transcriptionCoalesce": "gpt-5-mini",
  };
  jest.mocked(getGlobalConfigValues).mockResolvedValue(removed);
  for (const [configKey, value] of Object.entries(removed))
    await storeServerSetting(configKey, value);
  const resolved = await resolve();
  for (const key of ["promptEchoEnabled", "voteEnabled", "finalPassEnabled"])
    expect(resolved.transcription).not.toHaveProperty(key);
  expect(resolved.modelChoices).not.toHaveProperty("transcriptionCoalesce");
  expect(resolved.modelChoices?.transcription).toBe("gpt-transcribe");
});
