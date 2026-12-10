/** @jest-environment node */
import type { Request, Response } from "express";
import { getMockUser } from "../../src/repositories/mockStore";
import { ensureUserInGuild } from "../../src/services/guildAccessService";
import { resolveGuildHistoryAuthority } from "../../src/services/guildHistoryAuthorityService";
import { resolveAttendeeAccessEnabled } from "../../src/services/attendeeAccessSetting";
import {
  getMeetingHistoryService,
  listRecentMeetingsForGuildService,
} from "../../src/services/meetingHistoryService";
import {
  getMeetingUserIndexRepository,
  type MeetingUserIndexRepository,
} from "../../src/repositories/meetingUserIndexRepository";
import { checkUserMeetingAccess } from "../../src/services/meetingAccessService";
import { resolveLiveLink } from "../../src/trpc/routers/resolveLiveLink";
import { router } from "../../src/trpc/trpc";
import { recoveryMeetingDetailHistory } from "./recoveryMeetingDetail.fixture";

jest.mock("../../src/services/guildAccessService", () => ({
  ensureUserInGuild: jest.fn(),
}));
jest.mock("../../src/services/attendeeAccessSetting");
jest.mock("../../src/services/guildHistoryAuthorityService");
jest.mock("../../src/services/meetingHistoryService");
jest.mock("../../src/repositories/meetingUserIndexRepository");
jest.mock("../../src/services/meetingAccessService", () => ({
  checkUserMeetingAccess: jest.fn(),
  resolvePersonalMeetingSharedGuildIds: jest.fn(),
}));

const history = recoveryMeetingDetailHistory(
  "channel-1#2025-01-01T00:00:00.000Z",
);
const input = { meetingId: history.meetingId, serverId: history.guildId };
const caller = router({ resolveLiveLink }).createCaller({
  req: { session: {} } as Request,
  res: {} as Response,
  user: getMockUser(),
});
const list = jest.mocked(listRecentMeetingsForGuildService);
const membership = jest.mocked(ensureUserInGuild);
const access = jest.mocked(checkUserMeetingAccess);
const listIndexPage = jest.fn();

beforeEach(() => {
  jest.resetAllMocks();
  list.mockResolvedValue([history]);
  jest.mocked(getMeetingHistoryService).mockResolvedValue(history);
  membership.mockResolvedValue(true);
  listIndexPage.mockResolvedValue({ items: [] });
  jest.mocked(getMeetingUserIndexRepository).mockReturnValue({
    listByPrincipalTimestampPage: listIndexPage,
  } as MeetingUserIndexRepository);
  access.mockResolvedValue({ allowed: true, via: "channel_permissions" });
  jest.mocked(resolveAttendeeAccessEnabled).mockResolvedValue(false);
});

test("maps an authorized legacy ID to the canonical meeting key", async () => {
  await expect(caller.resolveLiveLink(input)).resolves.toEqual({
    historyId: history.channelId_timestamp,
  });
  expect(getMeetingHistoryService).toHaveBeenCalledTimes(1);
  expect(access).toHaveBeenCalledWith(
    expect.objectContaining({ meeting: history, guildId: history.guildId }),
  );
});

test("lets an excluded verified server administrator resolve only the saved key", async () => {
  jest
    .mocked(getMeetingHistoryService)
    .mockResolvedValue({ ...history, restrictedUserIds: [] });
  jest.mocked(resolveGuildHistoryAuthority).mockResolvedValue({
    allowed: true,
    via: "guild_administrator",
  });
  access.mockResolvedValue({ allowed: false, missing: [] });
  await expect(caller.resolveLiveLink(input)).resolves.toEqual({
    historyId: history.channelId_timestamp,
  });
  expect(access).not.toHaveBeenCalled();
});

test("rejects users without meeting access", async () => {
  access.mockResolvedValue({ allowed: false, missing: ["voice_connect"] });
  await expect(caller.resolveLiveLink(input)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});

test("does not read a server that the caller cannot access", async () => {
  membership.mockResolvedValue(false);
  await expect(caller.resolveLiveLink(input)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  expect(list).not.toHaveBeenCalled();
});

test("rechecks explicit former-member legacy links against saved access", async () => {
  const userId = getMockUser().id;
  membership.mockResolvedValue(false);
  const cursor = { userTimestamp: { S: history.timestamp } };
  listIndexPage.mockResolvedValueOnce({ items: [], nextCursor: cursor });
  listIndexPage.mockResolvedValue({
    items: [
      {
        record: {
          userId,
          userTimestamp: history.timestamp,
          guildId: history.guildId,
          channelId_timestamp: history.channelId_timestamp,
          meetingId: history.meetingId,
          timestamp: history.timestamp,
        },
        cursorAfter: cursor,
      },
    ],
  });
  jest.mocked(getMeetingHistoryService).mockResolvedValueOnce({
    ...history,
    restrictedUserIds: [userId],
  });
  await expect(caller.resolveLiveLink(input)).resolves.toEqual({
    historyId: history.channelId_timestamp,
  });
  expect(listIndexPage).toHaveBeenNthCalledWith(
    2,
    userId,
    expect.objectContaining({ cursor }),
  );
  jest.mocked(getMeetingHistoryService).mockResolvedValueOnce(history);
  await expect(caller.resolveLiveLink(input)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  expect(list).not.toHaveBeenCalled();
});

test("returns not found when the legacy ID has no recent history row", async () => {
  await expect(
    caller.resolveLiveLink({ ...input, meetingId: "missing" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(access).not.toHaveBeenCalled();
});
