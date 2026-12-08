import { isDesktopDiarizationEnabled } from "../../src/services/deepgramDiarizationService";
import { resolveConfigValue } from "../../src/services/unifiedConfigService";
import { config } from "../../src/services/configService";

jest.mock("../../src/services/unifiedConfigService", () => ({
  resolveConfigValue: jest.fn(),
  resolveBooleanValue: jest.fn(),
}));
jest.mock("../../src/services/configService", () => ({
  config: { deepgram: { apiKey: "key" } },
}));

const mockResolveConfigValue = jest.mocked(resolveConfigValue);
const mockConfig = jest.mocked(config);

beforeEach(() => {
  mockResolveConfigValue.mockReset();
  mockConfig.deepgram.apiKey = "key";
});

test("reads the global flag with an empty context", async () => {
  mockResolveConfigValue.mockResolvedValue(true);
  await expect(isDesktopDiarizationEnabled()).resolves.toBe(true);
  expect(mockResolveConfigValue).toHaveBeenCalledWith(
    {},
    "transcription.diarization.enabled",
    expect.any(Function),
  );
});

test("an unresolved flag means off", async () => {
  mockResolveConfigValue.mockResolvedValue(undefined);
  await expect(isDesktopDiarizationEnabled()).resolves.toBe(false);
});

test("no API key means off, without reading the flag", async () => {
  mockConfig.deepgram.apiKey = "";
  await expect(isDesktopDiarizationEnabled()).resolves.toBe(false);
  expect(mockResolveConfigValue).not.toHaveBeenCalled();
});
