import { jest } from "@jest/globals";
import { meetingAccessRouter } from "./meetingAccess";
import type { TrpcContext } from "../context";
import type { MeetingHistory } from "../../types/db";
import { readServerAccessPolicy } from "../../services/serverAccessPolicy";
import { getGuildMemberCached } from "../../services/discordCacheService";
import { currentMember } from "../../testSupport/meetingReader";
import {
  readGuildPrincipal,
  resolveGuildHistoryAuthority,
} from "../../services/guildHistoryAuthorityService";
import { getMeetingHistoryRepository } from "../../repositories/meetingHistoryRepository";
import {
  getDiscordRepository,
  type DiscordRepository,
} from "../../repositories/discordRepository";
import { updateSavedMeetingAccess } from "../../repositories/savedMeetingAccessRepository";
import { writeMeetingUserIndexForMeetingService } from "../../services/meetingUserIndexService";

jest.mock("../../services/discordCacheService");
jest.mock("../../services/serverAccessPolicy", () => ({
  ...jest.requireActual<object>("../../services/serverAccessPolicy"),
  readServerAccessPolicy: jest.fn(),
  readVoiceChannelReaders: async () => ({ revision: 0, roleIds: [] }),
}));
jest.mock("../../services/guildHistoryAuthorityService");
jest.mock("../../repositories/meetingHistoryRepository");
jest.mock("../../repositories/discordRepository");
jest.mock("../../repositories/savedMeetingAccessRepository", () => ({
  ...jest.requireActual<object>(
    "../../repositories/savedMeetingAccessRepository",
  ),
  updateSavedMeetingAccess: jest.fn(),
}));
jest.mock("../../services/meetingUserIndexService");

const guildId = "100000000000000001";
const voiceUser = "100000000000000002";
const chatUser = "100000000000000003";
const addedUser = "100000000000000004";
const admin = "100000000000000005";
const key = "100000000000000006#2026-12-10T00:00:00Z";
const input = { serverId: guildId, meetingId: key };
const context = { user: { id: admin, accessToken: "test" } } as TrpcContext;
const meeting: MeetingHistory = {
  guildId,
  channelId_timestamp: key,
  meetingId: "stored-meeting",
  channelId: "100000000000000006",
  timestamp: "2026-12-10T00:00:00Z",
  duration: 120,
  status: "complete",
  transcribeMeeting: true,
  generateNotes: true,
  participants: [{ id: voiceUser, username: "voice" }],
  attendees: [`<@${chatUser}>`],
  notes: "sensitive notes",
};

const getStrong = jest.fn<() => Promise<MeetingHistory | undefined>>();
const getGuildMember = jest.fn<DiscordRepository["getGuildMember"]>();
const searchGuildMembers = jest.fn<DiscordRepository["searchGuildMembers"]>();
const update = jest.mocked(updateSavedMeetingAccess);
const writeIndex = jest.mocked(writeMeetingUserIndexForMeetingService);

beforeEach(() => {
  jest.resetAllMocks();
  getStrong.mockResolvedValue(meeting);
  jest
    .mocked(getMeetingHistoryRepository)
    .mockReturnValue({ getStrong } as never);
  jest
    .mocked(getDiscordRepository)
    .mockReturnValue({ getGuildMember, searchGuildMembers } as never);
  jest.mocked(resolveGuildHistoryAuthority).mockResolvedValue({
    allowed: true,
    via: "guild_administrator",
  });
  update.mockResolvedValue(true);
  jest.mocked(readServerAccessPolicy).mockResolvedValue({
    revision: 1,
    portal: { mode: "all" },
    attendees: false,
    channelAccess: { mode: "off" },
  });
});

test("separates voice and chat participants from direct readers and omits meeting content from admin state", async () => {
  const state = await meetingAccessRouter
    .createCaller(context)
    .state({ ...input, includeMembers: true });
  expect(state).toEqual({
    manageable: true,
    restricted: false,
    readers: { mode: "inherit", userIds: [], roleIds: [] },
    version: 0,
    serverRules: {
      policy: expect.objectContaining({ attendees: false }),
      channel: { revision: 0, roleIds: [] },
      attendeeAccessEnabled: false,
      requiresNotesChannelAccess: false,
    },
    members: [],
    recorded: [
      { id: voiceUser, label: "voice", username: "voice" },
      { id: chatUser, label: chatUser, username: "" },
    ],
  });
});

test("denies non-administrators before reading the meeting or searching Discord", async () => {
  jest
    .mocked(resolveGuildHistoryAuthority)
    .mockResolvedValue({ allowed: false });
  await expect(
    meetingAccessRouter
      .createCaller(context)
      .searchMembers({ ...input, query: "jo" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(getStrong).not.toHaveBeenCalled();
  expect(searchGuildMembers).not.toHaveBeenCalled();
});

test("writes discovery pointers before committing verified additions and allows admin restore", async () => {
  getGuildMember.mockResolvedValue({ roles: [], user: { id: addedUser } });
  const caller = meetingAccessRouter.createCaller(context);
  await caller.update({
    ...input,
    version: 0,
    restrictedUserIds: [voiceUser, addedUser, addedUser],
  });
  expect(getGuildMember).toHaveBeenCalledTimes(1);
  expect(writeIndex).toHaveBeenCalledWith(
    expect.objectContaining({ restrictedUserIds: [voiceUser, addedUser] }),
  );
  expect(writeIndex.mock.invocationCallOrder[0]).toBeLessThan(
    update.mock.invocationCallOrder[0],
  );
  expect(update).toHaveBeenCalledWith(meeting, [voiceUser, addedUser]);

  getStrong.mockResolvedValue({
    ...meeting,
    accessVersion: 1,
    restrictedUserIds: [voiceUser, addedUser],
  });
  await caller.update({ ...input, version: 1, restrictedUserIds: null });
  expect(update).toHaveBeenLastCalledWith(
    expect.objectContaining({ accessVersion: 1 }),
    null,
  );
});

test("rejects stale writes and new grants to a bot", async () => {
  const caller = meetingAccessRouter.createCaller(context);
  await expect(
    caller.update({ ...input, version: 3, restrictedUserIds: [] }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  getGuildMember.mockResolvedValue({
    roles: [],
    user: { id: addedUser, bot: true },
  });
  await expect(
    caller.update({ ...input, version: 0, restrictedUserIds: [addedUser] }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(update).not.toHaveBeenCalled();
});

test("member search shows the server avatar and omits bot accounts", async () => {
  searchGuildMembers.mockResolvedValue([
    {
      roles: [],
      nick: "Marisol Chen",
      avatar: "a_server",
      user: { id: addedUser, username: "marisol", avatar: "profile" },
    },
    { roles: [], user: { id: voiceUser, bot: true } },
  ]);
  const results = await meetingAccessRouter
    .createCaller(context)
    .searchMembers({
      ...input,
      query: "mar",
    });
  expect(searchGuildMembers).toHaveBeenCalledWith(guildId, "mar");
  expect(results.members).toEqual([
    {
      id: addedUser,
      label: "Marisol Chen",
      username: "marisol",
      avatarUrl: `https://cdn.discordapp.com/guilds/${guildId}/users/${addedUser}/avatars/a_server.gif?size=64`,
    },
  ]);
});

test("drawer availability does not hydrate profiles and an open picker caps missing lookups", async () => {
  const ids = Array.from({ length: 17 }, (_, index) =>
    String(100000000000000100n + BigInt(index)),
  );
  getStrong.mockResolvedValue({ ...meeting, restrictedUserIds: ids });
  const caller = meetingAccessRouter.createCaller(context);
  const available = await caller.state({ ...input, includeMembers: false });
  expect(available.members).toEqual([]);
  expect(getGuildMemberCached).not.toHaveBeenCalled();
  const roster = await caller.state({ ...input, includeMembers: true });
  expect(roster.members.map(({ id }) => id)).toEqual(ids);
  expect(getGuildMemberCached).toHaveBeenCalledTimes(12);
});

test("caps new external members without contacting Discord", async () => {
  const restrictedUserIds = Array.from({ length: 25 }, (_, index) =>
    String(100000000000001100n + BigInt(index)),
  );
  await expect(
    meetingAccessRouter.createCaller(context).update({
      ...input,
      version: 0,
      restrictedUserIds,
    }),
  ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  expect(getGuildMember).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});

test("cancels unavailable member verification before writing access", async () => {
  const controller = new AbortController();
  const timeout = jest
    .spyOn(AbortSignal, "timeout")
    .mockReturnValueOnce(controller.signal);
  getGuildMember.mockImplementation(async (_guildId, _userId, signal) => {
    expect(signal).toBe(controller.signal);
    controller.abort();
    return new Promise(() => {});
  });
  try {
    await expect(
      meetingAccessRouter.createCaller(context).update({
        ...input,
        version: 0,
        restrictedUserIds: [addedUser],
      }),
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(writeIndex).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  } finally {
    timeout.mockRestore();
  }
});

test("role-only selections stay restricted and preserve the version check", async () => {
  const roleId = "100000000000009999";
  const roles = jest
    .fn<DiscordRepository["listGuildRoles"]>()
    .mockResolvedValue([{ id: roleId, name: "Role", permissions: "0" }]);
  jest
    .mocked(getDiscordRepository)
    .mockReturnValue({ getGuildMember, listGuildRoles: roles } as never);
  const readers = { mode: "selected" as const, userIds: [], roleIds: [roleId] };
  const caller = meetingAccessRouter.createCaller(context);
  await caller.update({ ...input, version: 0, readers });
  expect(update).toHaveBeenCalledWith(meeting, readers);
  await expect(
    caller.update({
      ...input,
      version: 0,
      readers: { ...readers, roleIds: [guildId] },
    }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
});
test("adding one reader preserves defaults and indexes only explicit people", async () => {
  getGuildMember.mockResolvedValue({ roles: [], user: { id: addedUser } });
  const readers = {
    mode: "inherit" as const,
    userIds: [addedUser],
    roleIds: [],
  };
  await meetingAccessRouter
    .createCaller(context)
    .update({ ...input, version: 0, readers });
  expect(writeIndex).toHaveBeenCalledWith(
    expect.objectContaining({
      additionalReaderIds: [addedUser],
      restrictedUserIds: undefined,
    }),
  );
  expect(update).toHaveBeenCalledWith(meeting, readers);
});

test("checks the saved and proposed exceptions without changing readers or opening the portal", async () => {
  const member = { ...currentMember(), roleIds: ["100000000000000010"] };
  jest.mocked(readGuildPrincipal).mockResolvedValue(member);
  jest.mocked(readServerAccessPolicy).mockResolvedValue({
    revision: 3,
    attendees: true,
    portal: { mode: "admins" },
    channelAccess: { mode: "off" },
  });
  const caller = meetingAccessRouter.createCaller(context);
  const change = {
    ...input,
    userId: voiceUser,
    readers: { mode: "inherit" as const, userIds: [], roleIds: member.roleIds },
  };
  const { saved, draft } = await caller.preview(change);
  expect(saved).toMatchObject({ verified: true, reasons: [] });
  expect(draft).toMatchObject({
    verified: true,
    reasons: ["meeting_role"],
    scope: "meeting",
  });
  expect(readGuildPrincipal).toHaveBeenCalledTimes(1);
  expect(update).not.toHaveBeenCalled();
  jest
    .mocked(resolveGuildHistoryAuthority)
    .mockResolvedValue({ allowed: false });
  await expect(caller.preview(change)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
