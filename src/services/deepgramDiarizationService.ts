import { CONFIG_KEYS } from "../config/keys";
import { config } from "./configService";
import {
  resolveBooleanValue,
  resolveConfigValue,
} from "./unifiedConfigService";

export async function isDesktopDiarizationEnabled(): Promise<boolean> {
  if (!config.deepgram.apiKey) return false;
  return (
    (await resolveConfigValue(
      {},
      CONFIG_KEYS.transcription.diarizationEnabled,
      resolveBooleanValue,
    )) ?? false
  );
}
