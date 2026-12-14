import { CONFIG_KEYS } from "../../src/config/keys";
import { getConfigEntry } from "../../src/config/registry";

test("the registry entry is global, superadmin, default off and ungated", () => {
  expect(CONFIG_KEYS.transcription.diarizationEnabled).toBe(
    "transcription.diarization.enabled",
  );
  const entry = getConfigEntry("transcription.diarization.enabled");
  expect(entry?.defaultValue).toBe(false);
  expect(Object.keys(entry?.scopes ?? {})).toEqual(["global"]);
  expect(entry?.scopes.global?.role).toBe("superadmin");
  expect(entry?.requiresExperimentalTag).toBeUndefined();
  expect(entry?.minTier).toBeUndefined();
});
