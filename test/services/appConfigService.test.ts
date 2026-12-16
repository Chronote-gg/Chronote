/** @jest-environment node */
const mockSend = jest.fn();

jest.mock("../../src/services/configService", () => ({
  config: {
    mock: { enabled: false },
    storage: { awsRegion: "local" },
    appConfig: {
      enabled: true,
      applicationId: "app",
      environmentId: "env",
      profileId: "profile",
      cacheTtlMs: 1500,
    },
  },
}));

jest.mock("@aws-sdk/client-appconfigdata", () => ({
  ...jest.requireActual<typeof import("@aws-sdk/client-appconfigdata")>(
    "@aws-sdk/client-appconfigdata",
  ),
  AppConfigDataClient: jest.fn(() => ({ send: mockSend })),
}));

function loadConfigReader() {
  const env = jest.replaceProperty(process, "env", {
    ...process.env,
    NODE_ENV: "development",
    JEST_WORKER_ID: "",
  });
  try {
    jest.resetModules();
    return jest.requireActual<
      typeof import("../../src/services/appConfigService")
    >("../../src/services/appConfigService").getGlobalConfigValues;
  } finally {
    env.restore();
  }
}

beforeEach(() => {
  jest.useFakeTimers({ now: 0 });
  mockSend
    .mockReset()
    .mockResolvedValueOnce({ InitialConfigurationToken: "initial" })
    .mockResolvedValueOnce({
      Configuration: Buffer.from('{"values":{"enabled":true}}'),
      NextPollConfigurationToken: "next",
      NextPollIntervalInSeconds: 1,
    });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test("AppConfig honors poll times and keeps cached values on blank updates", async () => {
  const read = loadConfigReader();
  mockSend
    .mockResolvedValueOnce({ Configuration: Buffer.from("  ") })
    .mockResolvedValueOnce({
      Configuration: Buffer.from('{"values":{"enabled":false}}'),
    });

  const first = await read();
  expect(first).toEqual({ enabled: true });
  jest.setSystemTime(999);
  expect(await read()).toBe(first);
  expect(mockSend).toHaveBeenCalledTimes(2);

  jest.setSystemTime(1000);
  expect(await read({ strict: true })).toBe(first);
  expect(mockSend.mock.calls[2][0].input.ConfigurationToken).toBe("next");
  jest.setSystemTime(2999);
  expect(await read()).toBe(first);
  expect(mockSend).toHaveBeenCalledTimes(3);

  jest.setSystemTime(3000);
  await expect(read()).resolves.toEqual({ enabled: false });
  expect(mockSend.mock.calls[3][0].input.ConfigurationToken).toBe("next");
});

test("AppConfig rejects invalid strict polls without advancing the cached token", async () => {
  const read = loadConfigReader();
  const first = await read();
  jest.setSystemTime(1000);
  const invalid = {
    Configuration: Buffer.from("{"),
    NextPollConfigurationToken: "invalid",
  };
  mockSend.mockResolvedValueOnce(invalid).mockResolvedValueOnce(invalid);
  const warn = jest.spyOn(console, "warn");

  await expect(read({ strict: true })).rejects.toThrow(
    "Invalid AppConfig payload",
  );
  expect(await read()).toBe(first);
  expect(mockSend.mock.calls[3][0].input.ConfigurationToken).toBe("next");
  expect(warn).toHaveBeenCalledTimes(2);
});
