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
    .mockResolvedValueOnce({
      Configuration: Buffer.from("  "),
      NextPollConfigurationToken: "after-blank",
    })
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
  expect(mockSend.mock.calls[3][0].input.ConfigurationToken).toBe(
    "after-blank",
  );
});

test("AppConfig rejects invalid strict polls and starts a fresh session without reusing a consumed token", async () => {
  const read = loadConfigReader();
  const first = await read();
  jest.setSystemTime(1000);
  const invalid = {
    Configuration: Buffer.from("{"),
    NextPollConfigurationToken: "invalid",
  };
  mockSend
    .mockResolvedValueOnce(invalid)
    .mockResolvedValueOnce({ InitialConfigurationToken: "fresh" })
    .mockResolvedValueOnce(invalid);
  const warn = jest.spyOn(console, "warn");

  await expect(read({ strict: true })).rejects.toThrow(
    "Invalid AppConfig payload",
  );
  expect(await read()).toBe(first);
  expect(mockSend.mock.calls[3][0].input.ApplicationIdentifier).toBe("app");
  expect(mockSend.mock.calls[4][0].input.ConfigurationToken).toBe("fresh");
  expect(warn).toHaveBeenCalled();
});

test("an unavailable cold poll never supplies a permissive default to strict reads", async () => {
  const read = loadConfigReader();
  mockSend.mockReset().mockRejectedValue(new Error("offline"));
  await expect(read({ strict: true })).rejects.toThrow("offline");
});
test("a blank initial poll cannot verify a global policy", async () => {
  const read = loadConfigReader();
  mockSend
    .mockReset()
    .mockResolvedValueOnce({ InitialConfigurationToken: "initial" })
    .mockResolvedValueOnce({ Configuration: Buffer.alloc(0) });
  await expect(read({ strict: true })).rejects.toThrow("AppConfig");
});
test("an invalid ordinary refresh cannot renew a cached allow decision for a strict reader", async () => {
  const read = loadConfigReader();
  await read();
  jest.setSystemTime(1000);
  mockSend
    .mockResolvedValueOnce({
      Configuration: Buffer.from('{"values":null}'),
      NextPollConfigurationToken: "invalid",
    })
    .mockRejectedValue(new Error("offline"));
  await expect(read()).resolves.toEqual({ enabled: true });
  await expect(read({ strict: true })).rejects.toThrow("offline");
});
