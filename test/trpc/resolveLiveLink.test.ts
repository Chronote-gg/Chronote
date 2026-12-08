/** @jest-environment node */
import type { Request, Response } from "express";
import { getMockUser } from "../../src/repositories/mockStore";
import { ensureUserInGuild } from "../../src/services/guildAccessService";
import { resolveAttendeeAccessEnabled } from "../../src/services/attendeeAccessSetting";
import { listRecentMeetingsForGuildService } from "../../src/services/meetingHistoryService";
import { checkUserMeetingAccess } from "../../src/services/meetingAccessService";
import { resolveLiveLink } from "../../src/trpc/routers/resolveLiveLink";
import { router } from "../../src/trpc/trpc";
import { recoveryMeetingDetailHistory } from "./recoveryMeetingDetail.fixture";

jest.mock("../../src/services/guildAccessService", () => ({
  ensureUserInGuild: jest.fn(),
}));
jest.mock("../../src/services/attendeeAccessSetting");
jest.mock("../../src/services/meetingHistoryService", () => ({
  listRecentMeetingsForGuildService: jest.fn(),
}));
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

beforeEach(() => {
  jest.resetAllMocks();
  list.mockResolvedValue([history]);
  membership.mockResolvedValue(true);
  access.mockResolvedValue({ allowed: true, via: "channel_permissions" });
  jest.mocked(resolveAttendeeAccessEnabled).mockResolvedValue(false);
});

test("maps an authorized legacy ID to the canonical meeting key", async () => {
  await expect(caller.resolveLiveLink(input)).resolves.toEqual({
    historyId: history.channelId_timestamp,
  });
  expect(access).toHaveBeenCalledWith(
    expect.objectContaining({ meeting: history, guildId: history.guildId }),
  );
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

test("returns not found when the legacy ID has no recent history row", async () => {
  await expect(
    caller.resolveLiveLink({ ...input, meetingId: "missing" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(access).not.toHaveBeenCalled();
});
