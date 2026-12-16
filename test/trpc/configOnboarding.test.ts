import type { Request, Response } from "express";
import { getMockUser, resetMockStore } from "../../src/repositories/mockStore";
import { getConfigOverridesRepository } from "../../src/repositories/configOverridesRepository";
import { config } from "../../src/services/configService";
import { getGlobalConfigValues } from "../../src/services/appConfigService";
import { captureEvent } from "../../src/services/analyticsService";
import {
  ensureBotInGuild,
  ensureManageGuildWithUserToken,
} from "../../src/services/guildAccessService";
import { configRouter } from "../../src/trpc/routers/config";

jest.mock("../../src/services/guildAccessService", () => ({
  ensureManageGuildWithUserToken: jest.fn(),
  ensureBotInGuild: jest.fn(),
}));
jest.mock("../../src/services/appConfigService", () => ({
  getGlobalConfigValues: jest.fn(),
}));
jest.mock("../../src/services/analyticsService", () => ({
  captureEvent: jest.fn(),
}));

const serverId = "900000000000000001";
const language = { serverId, field: "language" } as const;
const context = { serverId, field: "context" } as const;
const mockState = config.mock.enabled;
const caller = () =>
  configRouter.createCaller({
    req: { session: {}, headers: {} } as Request,
    res: { setHeader: jest.fn() } as unknown as Response,
    user: getMockUser(),
  });

beforeEach(() => {
  config.mock.enabled = true;
  resetMockStore();
  jest.clearAllMocks();
  jest.mocked(ensureManageGuildWithUserToken).mockResolvedValue(true);
  jest.mocked(ensureBotInGuild).mockResolvedValue(true);
  jest.mocked(getGlobalConfigValues).mockResolvedValue({});
});
afterEach(() => {
  jest.restoreAllMocks();
  config.mock.enabled = mockState;
});

test("onboarding reads one setting consistently, honoring the language default and a saved override", async () => {
  const api = caller();
  const read = jest.spyOn(getConfigOverridesRepository(), "get");
  const snapshot = jest.spyOn(getConfigOverridesRepository(), "listByScope");
  await expect(api.onboarding(language)).resolves.toStrictEqual({
    field: "language",
    value: "auto",
  });
  expect(read).toHaveBeenCalledWith(
    "server#" + serverId,
    "transcription.language",
    true,
    undefined,
  );
  expect(snapshot).not.toHaveBeenCalled();
  jest
    .mocked(getGlobalConfigValues)
    .mockResolvedValue({ "transcription.language": "de" });
  await expect(api.onboarding(language)).resolves.toStrictEqual({
    field: "language",
    value: "de",
  });
  await api.setServerOverride({
    serverId,
    key: "transcription.language",
    value: "fr",
  });
  await expect(api.onboarding(language)).resolves.toStrictEqual({
    field: "language",
    value: "fr",
  });
  await expect(
    api.setServerOverride({
      serverId,
      key: "transcription.language",
      value: "unsupported",
    }),
  ).rejects.toThrow();
  await expect(api.onboarding(language)).resolves.toStrictEqual({
    field: "language",
    value: "fr",
  });
  await api.setServerOverride({
    serverId,
    key: "transcription.language",
    value: "auto",
  });
  await expect(api.onboarding(language)).resolves.toStrictEqual({
    field: "language",
    value: "auto",
  });
});

test("context is isolated by guild, can be cleared, and never leaks into events or the language response", async () => {
  const api = caller();
  const value = "Private project shorthand";
  const key = "context.instructions";
  await api.setServerOverride({ serverId, key, value });
  await expect(api.onboarding(context)).resolves.toStrictEqual({
    field: "context",
    value,
  });
  await expect(
    caller().onboarding({ ...context, serverId: "222222222222222222" }),
  ).resolves.toStrictEqual({ field: "context", value: "" });
  await expect(api.onboarding(language)).resolves.toStrictEqual({
    field: "language",
    value: "auto",
  });
  await api.clearServerOverride({ serverId, key });
  await expect(api.onboarding(context)).resolves.toStrictEqual({
    field: "context",
    value: "",
  });
  expect(captureEvent).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(jest.mocked(captureEvent).mock.calls)).not.toContain(
    value,
  );
});

test("onboarding requires management permission for reads and writes and refuses missing bots", async () => {
  const api = caller();
  jest.mocked(ensureManageGuildWithUserToken).mockResolvedValue(false);
  await expect(api.onboarding(context)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(
    api.setServerOverride({
      serverId,
      key: "transcription.language",
      value: "zh",
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    api.clearServerOverride({ serverId, key: "context.instructions" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(ensureBotInGuild).not.toHaveBeenCalled();
  jest.mocked(ensureManageGuildWithUserToken).mockResolvedValue(true);
  jest.mocked(ensureBotInGuild).mockResolvedValue(false);
  await expect(api.onboarding(language)).rejects.toMatchObject({
    code: "BAD_REQUEST",
  });
  expect(captureEvent).not.toHaveBeenCalled();
});

test("arbitrary keys and unavailable configuration never yield a guessed editable value", async () => {
  const api = caller();
  await expect(
    api.onboarding({ ...language, field: "models.notes" as "language" }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  jest
    .mocked(getGlobalConfigValues)
    .mockRejectedValueOnce(new Error("temporarily unavailable"));
  await expect(api.onboarding(language)).rejects.toThrow(
    "temporarily unavailable",
  );
  expect(getGlobalConfigValues).toHaveBeenCalledWith({ strict: true });
});

test("the server memory control prevents stale saves and cannot be changed through the ordinary override APIs", async () => {
  const api = caller();
  const key = "context.meetingMemory";
  const initial = await api.meetingMemory({ serverId });
  expect(initial).toMatchObject({ enabled: false, epoch: null });
  await expect(
    api.changeMemory({ serverId, action: "enable", epoch: null }),
  ).resolves.toEqual({ ok: true });
  const enabled = await api.meetingMemory({ serverId });
  expect(enabled.enabled).toBe(true);
  expect(enabled.epoch).toBeTruthy();
  await expect(
    api.setServerOverride({ serverId, key, value: "off" }),
  ).rejects.toThrow();
  await expect(api.clearServerOverride({ serverId, key })).rejects.toThrow();
  await api.changeMemory({ serverId, action: "reset", epoch: enabled.epoch });
  const reset = await api.meetingMemory({ serverId });
  expect(reset.enabled).toBe(true);
  expect(reset.epoch).not.toEqual(enabled.epoch);
  await expect(
    api.changeMemory({ serverId, action: "disable", epoch: enabled.epoch }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await api.changeMemory({ serverId, action: "disable", epoch: reset.epoch });
  await expect(api.meetingMemory({ serverId })).resolves.toMatchObject({
    enabled: false,
  });
  await expect(
    api.reviewMemory({ serverId, epoch: reset.epoch! }),
  ).resolves.toEqual([]);
  await expect(api.meetingMemory({ serverId: "456" })).resolves.toMatchObject({
    enabled: false,
    epoch: null,
  });
  const events = jest.mocked(captureEvent).mock.calls;
  expect(events).toHaveLength(3);
  expect(JSON.stringify(events)).not.toContain(reset.epoch);
  expect(JSON.stringify(events)).not.toContain(enabled.epoch);
});

test("a non-manager or a removed bot cannot manage or read memory", async () => {
  const api = caller();
  jest.mocked(ensureManageGuildWithUserToken).mockResolvedValue(false);
  await expect(api.meetingMemory({ serverId })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(
    api.reviewMemory({
      serverId,
      epoch: "c8e0dc9b-09a7-4d21-8898-a6ad410b0154",
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    api.changeMemory({ serverId, action: "enable", epoch: null }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  jest.mocked(ensureManageGuildWithUserToken).mockResolvedValue(true);
  jest.mocked(ensureBotInGuild).mockResolvedValue(false);
  await expect(
    api.changeMemory({ serverId, action: "enable", epoch: null }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(captureEvent).not.toHaveBeenCalled();
});
