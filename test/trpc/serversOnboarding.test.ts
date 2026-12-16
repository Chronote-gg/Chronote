/** @jest-environment node */
import type { Request, Response } from "express";
import { serversRouter } from "../../src/trpc/routers/servers";
import { ensureBotPresence } from "../../src/trpc/routers/ensureBotPresence";
import {
  ensureBotInGuild,
  ensureManageGuildWithUserToken,
} from "../../src/services/guildAccessService";
import {
  listBotGuildsCached,
  listUserGuildsCached,
  listGuildChannelsCached,
  listGuildRolesCached,
  getGuildMemberCached,
} from "../../src/services/discordCacheService";
import { getMockUser } from "../../src/repositories/mockStore";

jest.mock("../../src/services/guildAccessService");
jest.mock("../../src/services/discordCacheService");

const actor = (session = {}) => ({
  req: { session, headers: {} } as Request,
  res: { setHeader: jest.fn() } as unknown as Response,
  user: getMockUser(),
});
const a = { id: "guild-a", name: "Server A", permissions: "32", owner: false };
const b = { id: "guild-b", name: "Server B", permissions: "0", owner: false };
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(ensureBotInGuild).mockResolvedValue(true);
  jest.mocked(ensureManageGuildWithUserToken).mockResolvedValue(true);
  jest.mocked(listBotGuildsCached).mockResolvedValue([a, b]);
  jest.mocked(listUserGuildsCached).mockResolvedValue([a, b]);
});

test("both server lists start together and a warm revisit needs neither channels nor another Discord call", async () => {
  let resolve!: () => void;
  const gate = new Promise<void>((done) => {
    resolve = done;
  });
  const both: string[] = [];
  jest.mocked(listUserGuildsCached).mockImplementationOnce(async () => {
    both.push("user");
    await gate;
    return [a, b];
  });
  jest.mocked(listBotGuildsCached).mockImplementationOnce(async () => {
    both.push("bot");
    await gate;
    return [b];
  });
  const caller = serversRouter.createCaller(actor());
  const result = caller.listEligible();
  await new Promise<void>((done) => setImmediate(done));
  expect(both.sort()).toEqual(["bot", "user"]);
  resolve();
  const expected = { guilds: [{ id: b.id, name: b.name, canManage: false }] };
  await expect(result).resolves.toEqual(expected);
  await expect(caller.listEligible()).resolves.toEqual(expected);
  expect(listUserGuildsCached).toHaveBeenCalledTimes(1);
  expect(listBotGuildsCached).toHaveBeenCalledTimes(1);
  expect(listGuildChannelsCached).not.toHaveBeenCalled();
});

test("opening one server does not hide another or refresh an old permission decision", async () => {
  const session = {};
  const ctx = actor(session);
  await ensureBotPresence(ctx, a.id);
  expect(session).toEqual({});
  const list = await serversRouter.createCaller(ctx).listEligible();
  expect(list.guilds.map((g) => g.id)).toEqual([a.id, b.id]);
  await ensureBotPresence(ctx, b.id);
  expect(ensureBotInGuild).toHaveBeenCalledTimes(1);
  jest.mocked(ensureBotInGuild).mockResolvedValueOnce(false);
  await expect(ensureBotPresence(ctx, "removed")).rejects.toMatchObject({
    code: "BAD_REQUEST",
  });
  jest.mocked(ensureBotInGuild).mockResolvedValueOnce(true);
  await expect(ensureBotPresence(ctx, "new")).resolves.toBeUndefined();
  expect(session).toMatchObject({ botGuildIds: [a.id, b.id] });
});

test("the channels and permission requests start together only after access and bot checks", async () => {
  const caller = serversRouter.createCaller(actor());
  jest.mocked(ensureManageGuildWithUserToken).mockResolvedValueOnce(false);
  await expect(caller.channels({ serverId: a.id })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  jest.mocked(ensureBotInGuild).mockResolvedValueOnce(false);
  await expect(caller.channels({ serverId: a.id })).rejects.toMatchObject({
    code: "BAD_REQUEST",
  });
  expect(listGuildChannelsCached).not.toHaveBeenCalled();
  expect(listGuildRolesCached).not.toHaveBeenCalled();
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  jest.mocked(listGuildChannelsCached).mockImplementationOnce(async () => {
    await gate;
    return [];
  });
  jest.mocked(listGuildRolesCached).mockResolvedValueOnce([]);
  jest.mocked(getGuildMemberCached).mockResolvedValueOnce({ roles: [] });
  const pending = caller.channels({ serverId: a.id });
  await new Promise<void>((done) => setImmediate(done));
  expect(listGuildRolesCached).toHaveBeenCalledWith(a.id);
  release();
  await expect(pending).resolves.toEqual({
    voiceChannels: [],
    textChannels: [],
  });
});
