/** @jest-environment node */
import {
  getGuild,
  getGuildMember,
  listGuildChannels,
  listGuildRoles,
  DiscordApiError,
} from "../../src/services/discordService";
import {
  checkUserMeetingAccess,
  previewMeetingAccess,
  type MeetingAccessContext,
} from "../../src/services/meetingAccessService";
import {
  saveAccessPolicy,
  type ServerAccessPolicy,
} from "../../src/services/serverAccessPolicy";
import { resetMockStore } from "../../src/repositories/mockStore";

jest.mock("../../src/services/discordService", () => ({
  ...jest.requireActual("../../src/services/discordService"),
  getGuild: jest.fn(),
  getGuildMember: jest.fn(),
  listGuildChannels: jest.fn(),
  listGuildRoles: jest.fn(),
}));

const guildId = "100000000000000011";
const userId = "100000000000000012";
const staff = "100000000000000013";
const partner = "100000000000000014";
const channelId = "100000000000000015";
const textChannelId = "100000000000000016";
const actor = { guildId, userId };
const meeting = { guildId, channelId, textChannelId };
const onRoster = { participants: [{ id: userId, username: "Participant" }] };
const role = { mode: "roles" as const, roleIds: [staff] };
const permissions = String((1n << 10n) | (1n << 16n) | (1n << 20n));
const setMember = (roles: string[]) =>
  jest
    .mocked(getGuildMember)
    .mockResolvedValue({ roles, user: { id: userId } });
const policy = (overrides: Partial<ServerAccessPolicy>) =>
  saveAccessPolicy(
    { scope: "server", guildId },
    {
      revision: 0,
      portal: { mode: "all" },
      attendees: true,
      channelAccess: { mode: "off" },
      ...overrides,
    },
    userId,
  );
const voiceGrant = () =>
  saveAccessPolicy(
    { scope: "channel", guildId, channelId },
    { revision: 0, roleIds: [partner] },
    userId,
  );
type Input = Parameters<typeof checkUserMeetingAccess>[0];
const read = (
  changes: Partial<Input["meeting"]> = {},
  purpose: Input["purpose"] = "browse",
  accessContext?: MeetingAccessContext,
) =>
  checkUserMeetingAccess({
    ...actor,
    meeting: { ...meeting, ...changes },
    purpose,
    accessContext,
  });

beforeEach(() => {
  resetMockStore();
  jest.resetAllMocks();
  jest
    .mocked(getGuild)
    .mockResolvedValue({ id: guildId, owner_id: "owner", name: "Example" });
  setMember([staff, partner]);
  jest.mocked(listGuildRoles).mockResolvedValue([
    { id: guildId, permissions },
    { id: staff, permissions: "0" },
    { id: partner, permissions: "0" },
  ]);
  jest.mocked(listGuildChannels).mockResolvedValue([
    { id: channelId, name: "Voice", type: 2 },
    { id: textChannelId, name: "Notes", type: 0 },
  ]);
});
test("existing and future history starts with the roster, never channel permissions alone", async () => {
  await expect(read()).resolves.toMatchObject({ allowed: false });
  await expect(read(onRoster)).resolves.toMatchObject({
    allowed: true,
    via: "attendee",
  });
  await expect(
    read({ attendees: ["<@" + userId + ">"] }),
  ).resolves.toMatchObject({ allowed: true, via: "attendee" });
});
test.each([
  [404, false],
  [429, null],
  [500, null],
] as const)(
  "requires present membership before any server exception (%i)",
  async (status, allowed) => {
    jest
      .mocked(getGuildMember)
      .mockRejectedValue(new DiscordApiError(status, "Unavailable"));
    await expect(
      read(
        { ...onRoster, restrictedUserIds: [userId], readerRoleIds: [staff] },
        "direct",
      ),
    ).resolves.toMatchObject({ allowed });
    await expect(read(onRoster)).resolves.toMatchObject({ allowed });
  },
);
test.each(["guild_owner", "guild_administrator"] as const)(
  "includes %s in an old empty selection until demotion",
  async (via) => {
    if (via === "guild_owner")
      jest.mocked(getGuild).mockResolvedValueOnce({
        id: guildId,
        owner_id: userId,
        name: "Example",
      });
    else
      jest.mocked(listGuildRoles).mockResolvedValueOnce([
        { id: guildId, permissions: "0" },
        { id: staff, permissions: "8" },
        { id: partner, permissions: "0" },
      ]);
    await expect(read({ restrictedUserIds: [] })).resolves.toMatchObject({
      allowed: true,
      via,
    });
    await expect(read({ restrictedUserIds: [] })).resolves.toMatchObject({
      allowed: false,
    });
    await expect(read({ restrictedUserIds: [userId] })).resolves.toMatchObject({
      allowed: true,
      via: "meeting_allowlist",
    });
  },
);
test("a blocked attendee or channel reader needs a person or role on that meeting to use the direct link", async () => {
  await policy({ portal: { mode: "admins" }, channelAccess: { mode: "all" } });
  await voiceGrant();
  await expect(read(onRoster, "direct")).resolves.toMatchObject({
    allowed: false,
  });
  for (const grant of [
    { restrictedUserIds: [userId] },
    { additionalReaderIds: [userId] },
    { readerRoleIds: [partner] },
  ]) {
    await expect(read(grant, "direct")).resolves.toMatchObject({
      allowed: true,
      scope: "meeting",
    });
    await expect(read(grant)).resolves.toMatchObject({ allowed: false });
  }
  setMember([staff]);
  await expect(
    read({ readerRoleIds: [partner] }, "direct"),
  ).resolves.toMatchObject({ allowed: false });
});
test("a voice grant ignores channel overwrites, never survives a restricted list or missing original channel", async () => {
  await policy({ portal: role });
  await voiceGrant();
  jest
    .mocked(listGuildChannels)
    .mockResolvedValue([{ id: channelId, type: 2, name: "Voice" }]);
  await expect(read()).resolves.toMatchObject({
    allowed: true,
    via: "voice_channel_role",
  });
  await expect(
    read({ ...onRoster, restrictedUserIds: [] }),
  ).resolves.toMatchObject({ allowed: false });
  jest.mocked(listGuildChannels).mockResolvedValue([]);
  await expect(read()).resolves.toMatchObject({ allowed: false });
  await expect(read({ readerRoleIds: [partner] })).resolves.toMatchObject({
    allowed: true,
    via: "meeting_role",
  });
});
test.each([true, false])(
  "channel-qualified roles must meet both checks when attendees=%s",
  async (attendees) => {
    await policy({ attendees, channelAccess: role });
    await expect(read()).resolves.toMatchObject({
      allowed: true,
      via: "channel_permissions",
    });
    await expect(read({ textChannelId: undefined })).resolves.toMatchObject({
      allowed: false,
    });
    setMember([partner]);
    await expect(read()).resolves.toMatchObject({ allowed: false });
    await expect(read(onRoster)).resolves.toMatchObject({ allowed: attendees });
  },
);
test.each([
  [channelId, 1 << 20],
  [textChannelId, 1 << 16],
])("denies an overwrite on %s even for a qualifying role", async (id, flag) => {
  await policy({ channelAccess: { mode: "all" } });
  const denied = {
    permission_overwrites: [
      { id: staff, type: 0, allow: "0", deny: String(flag) },
    ],
  };
  jest.mocked(listGuildChannels).mockResolvedValue([
    {
      id: channelId,
      type: 2,
      name: "Voice",
      ...(id === channelId ? denied : {}),
    },
    {
      id: textChannelId,
      type: 0,
      name: "Notes",
      ...(id === textChannelId ? denied : {}),
    },
  ]);
  await expect(read()).resolves.toMatchObject({ allowed: false });
});
test("restricted clients never inherit a human selection or a role grant", async () => {
  await voiceGrant();
  await expect(
    read(
      { ...onRoster, readerRoleIds: [staff], additionalReaderIds: [userId] },
      "restricted",
    ),
  ).resolves.toMatchObject({ allowed: false });
});
test("preview preserves independent reasons and never fabricates a revocation", async () => {
  await voiceGrant();
  const saved = { ...meeting, ...onRoster, readerRoleIds: [partner] };
  const preview = await previewMeetingAccess({ ...actor, meeting: saved });
  expect(preview.reasons).toEqual([
    "meeting_role",
    "attendee",
    "voice_channel_role",
  ]);
  const updated = await previewMeetingAccess({
    ...actor,
    meeting: { ...saved, readerRoleIds: [] },
  });
  expect(updated.reasons).toEqual(["attendee", "voice_channel_role"]);
  jest.mocked(getGuildMember).mockRejectedValue(new Error("offline"));
  await expect(
    previewMeetingAccess({ ...actor, meeting: saved }),
  ).resolves.toMatchObject({ verified: false });
});
test("does not reuse membership outside one request", async () => {
  const context: MeetingAccessContext = new Map();
  await Promise.all([
    read(onRoster, "browse", context),
    read(onRoster, "browse", context),
  ]);
  expect(getGuildMember).toHaveBeenCalledTimes(1);
  jest
    .mocked(getGuildMember)
    .mockRejectedValue(new DiscordApiError(404, "No longer a member"));
  await expect(read(onRoster)).resolves.toMatchObject({ allowed: false });
});

test("the posted notes channel is authoritative when the original destination differs", async () => {
  await policy({ channelAccess: { mode: "all" } });
  expect(await read({ notesChannelId: "removed-destination" })).toMatchObject({
    allowed: false,
  });
  expect(
    await read({
      textChannelId: "earlier-destination",
      notesChannelId: textChannelId,
    }),
  ).toMatchObject({ allowed: true, via: "channel_permissions" });
});

test("text channel permission bits cannot establish a voice connection", async () => {
  await policy({ channelAccess: { mode: "all" } });
  expect(await read({ channelId: textChannelId })).toMatchObject({
    allowed: false,
  });
});
