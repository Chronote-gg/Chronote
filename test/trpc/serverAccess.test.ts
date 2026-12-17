import { askRouter } from "../../src/trpc/routers/ask";
import { getAskApplicationRun } from "../../src/services/askApplicationService";
import { invalidateGuildAccess } from "../../src/services/guildAccessWatch";
jest.mock("../../src/services/askApplicationService", () => ({
  getAskApplicationRun: jest.fn(),
}));
jest.mock("../../src/services/guildAccessService", () => ({
  ...jest.requireActual("../../src/services/guildAccessService"),
  ensureManageGuildWithUserToken: jest.fn(async () => true),
}));
import {
  audienceMatches,
  readVoiceChannelReaders,
} from "../../src/services/serverAccessPolicy";
import { CONFIG_KEYS } from "../../src/config/keys";
import { resetMockStore } from "../../src/repositories/mockStore";
import { setConfigOverrideForScope } from "../../src/services/configOverridesService";
import { resolveAttendeeAccessEnabled } from "../../src/services/attendeeAccessSetting";
import {
  listGuildChannels,
  getGuild,
  getGuildMember,
  listGuildRoles,
} from "../../src/services/discordService";
import { serverAccessRouter } from "../../src/trpc/routers/serverAccess";
import type { TrpcContext } from "../../src/trpc/context";

jest.mock("../../src/services/discordService", () => ({
  ...jest.requireActual("../../src/services/discordService"),
  listGuildChannels: jest.fn(),
  getGuild: jest.fn(),
  getGuildMember: jest.fn(),
  listGuildRoles: jest.fn(),
}));

const serverId = "100000000000000001";
const actor = "100000000000000002";
const roleId = "100000000000000003";
const context = {
  user: { id: actor, accessToken: "test" },
  req: { session: {} },
} as TrpcContext;
const caller = () => serverAccessRouter.createCaller(context);
const key = { serverId };
const defaults = {
  revision: 0,
  portal: { mode: "all" },
  attendees: true,
  channelAccess: { mode: "off" },
} as const;
const change = {
  serverId,
  policy: {
    ...defaults,
    attendees: false,
    portal: { mode: "roles" as const, roleIds: [roleId] },
  },
};

beforeEach(() => {
  resetMockStore();
  jest.resetAllMocks();
  jest
    .mocked(getGuild)
    .mockResolvedValue({ id: serverId, name: "Test", owner_id: "other" });
  jest
    .mocked(getGuildMember)
    .mockResolvedValue({ user: { id: actor }, roles: [roleId] });
  jest.mocked(listGuildRoles).mockResolvedValue([
    { id: serverId, permissions: "0" },
    { id: roleId, permissions: "32", name: "Staff" },
  ]);
});

const setLegacy = (value: unknown) =>
  setConfigOverrideForScope(
    { scope: "server", guildId: serverId },
    CONFIG_KEYS.meetings.attendeeAccessEnabled,
    value,
    actor,
  );
test("preserves disabled attendance without adding channel access", async () => {
  await expect(caller().get(key)).resolves.toEqual(defaults);
  await setLegacy(false);
  await expect(caller().get(key)).resolves.toEqual({
    ...defaults,
    attendees: false,
  });
});
test("malformed policy never grants attendance", async () => {
  await setLegacy("invalid");
  await expect(resolveAttendeeAccessEnabled(serverId)).resolves.toBe(false);
  await expect(caller().get(key)).rejects.toMatchObject({
    code: "INTERNAL_SERVER_ERROR",
  });
});
test("Manage Server can save and stale changes fail", async () => {
  await expect(caller().roles(key)).resolves.toEqual([
    { id: roleId, name: "Staff" },
  ]);
  await expect(caller().save(change)).resolves.toEqual({
    ...change.policy,
    revision: 1,
  });
  await expect(resolveAttendeeAccessEnabled(serverId)).resolves.toBe(false);
  await expect(caller().save(change)).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(caller().get(key)).resolves.toEqual({
    ...change.policy,
    revision: 1,
  });
});
test("rejects a manager whose role was just removed", async () => {
  await caller().get(key);
  jest
    .mocked(getGuildMember)
    .mockResolvedValue({ user: { id: actor }, roles: [] });
  await expect(caller().save(change)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(caller().roles(key)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
test.each([[], [serverId], ["100000000000000099"]])(
  "rejects invalid role choices %#",
  async (...roleIds) => {
    await expect(
      caller().save({
        serverId,
        policy: { ...defaults, channelAccess: { mode: "roles", roleIds } },
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  },
);
test("serializes concurrent edits to the same version", async () => {
  const writes = await Promise.allSettled([
    caller().save(change),
    caller().save(change),
  ]);
  expect(writes.map((w) => w.status).sort()).toEqual(["fulfilled", "rejected"]);
});

test("matches any one current role and rejects a recreated role", () => {
  const audience = { mode: "roles" as const, roleIds: [roleId, "other"] };
  expect(audienceMatches(audience, ["unrelated", roleId])).toBe(true);
  expect(audienceMatches(audience, ["new-id"])).toBe(false);
  expect(audienceMatches({ mode: "admins" }, [roleId])).toBe(false);
});

test("channel grants cover existing and later meetings only in that voice channel", async () => {
  const channelId = "100000000000000011";
  jest
    .mocked(listGuildChannels)
    .mockResolvedValue([{ id: channelId, type: 2, name: "Voice" }]);
  const grant = { serverId, channelId, revision: 0, roleIds: [roleId] };
  await expect(caller().saveChannel(grant)).resolves.toMatchObject({
    revision: 1,
    roleIds: [roleId],
  });
  await expect(readVoiceChannelReaders(serverId, channelId)).resolves.toEqual({
    revision: 1,
    roleIds: [roleId],
  });
  await expect(caller().channels(key)).resolves.toEqual([
    { channelId, roleIds: [roleId], revision: 1 },
  ]);
  await expect(readVoiceChannelReaders(serverId, "missing")).resolves.toEqual({
    revision: 0,
    roleIds: [],
  });
  await expect(caller().saveChannel(grant)).rejects.toMatchObject({
    code: "CONFLICT",
  });
  jest.mocked(listGuildChannels).mockResolvedValue([]);
  await expect(
    caller().saveChannel({ ...grant, revision: 1 }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(
    caller().saveChannel({ ...grant, revision: 1, roleIds: [] }),
  ).resolves.toEqual({ revision: 2, roleIds: [] });
  await expect(caller().channels(key)).resolves.toEqual([]);
  await expect(readVoiceChannelReaders(serverId, channelId)).resolves.toEqual({
    revision: 2,
    roleIds: [],
  });
});

test("an open Ask subscription stops before the next result after portal access is revoked", async () => {
  const run = jest.mocked(getAskApplicationRun);
  const record = {
    runId: "current",
    conversationId: "conversation",
    requestId: "request",
    question: "Status?",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  };
  run
    .mockResolvedValueOnce({ ...record, status: "running", text: "first" })
    .mockResolvedValueOnce({ ...record, status: "completed", text: "second" });
  const stream = await askRouter
    .createCaller(context)
    .watchRun({ serverId, conversationId: "conversation", runId: "current" });
  const it = stream[Symbol.asyncIterator]();
  await expect(it.next()).resolves.toMatchObject({ value: { text: "first" } });
  jest
    .mocked(getGuildMember)
    .mockRejectedValue(new Error("No longer a member"));
  invalidateGuildAccess(serverId);
  await expect(it.next()).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(run).toHaveBeenCalledTimes(1);
});
