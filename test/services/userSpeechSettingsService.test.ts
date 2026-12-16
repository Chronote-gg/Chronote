import { buildUserSpeechSettingsRecord } from "../../src/services/userSpeechSettingsService";
import type { UserSpeechSettings } from "../../src/types/db";

const identity = {
  guildId: "guild",
  userId: "speaker",
  updatedBy: "editor",
};
const existing: UserSpeechSettings = {
  ...identity,
  updatedAt: "2025-01-01T00:00:00.000Z",
  updatedBy: "original",
  chatTtsDisabled: true,
  chatTtsVoice: "voice",
  chatTtsSpokenName: "Speaker",
  chatTtsSpeakerPrefixMode: "always",
  chatTtsVolumePercent: 75,
};

test("speech settings keep omitted values, clear explicit resets and retain zero volume", () => {
  const settings = buildUserSpeechSettingsRecord({
    ...identity,
    existing,
    update: {
      chatTtsDisabled: false,
      chatTtsVoice: null,
      chatTtsVolumePercent: 0,
    },
  });
  expect(settings).toStrictEqual({
    ...identity,
    updatedAt: expect.any(String),
    chatTtsSpokenName: "Speaker",
    chatTtsSpeakerPrefixMode: "always",
    chatTtsVolumePercent: 0,
  });
});

test("speech settings drop the record after the last override is cleared", () => {
  expect(
    buildUserSpeechSettingsRecord({
      ...identity,
      existing,
      update: {
        chatTtsDisabled: false,
        chatTtsVoice: "",
        chatTtsSpokenName: null,
        chatTtsSpeakerPrefixMode: null,
        chatTtsVolumePercent: null,
      },
    }),
  ).toBeUndefined();
});

test("speech settings retain zero volume as the only override", () => {
  expect(
    buildUserSpeechSettingsRecord({
      ...identity,
      update: { chatTtsVolumePercent: 0 },
    }),
  ).toStrictEqual({
    ...identity,
    updatedAt: expect.any(String),
    chatTtsVolumePercent: 0,
  });
});
