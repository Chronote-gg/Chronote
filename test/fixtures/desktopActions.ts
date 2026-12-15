import { afterEach, beforeEach, jest } from "@jest/globals";
import * as cache from "../../src/services/discordCacheService";
import * as attendees from "../../src/services/attendeeAccessSetting";
import { getMockStore } from "../../src/repositories/mockStore";
import { createMeeting } from "../../src/testSupport/mcpMeetingFixture";
import type { MeetingHistory } from "../../src/types/db";
import {
  authorizeDesktopToken,
  createDesktopServer,
  closeServer,
  mockDesktopUser,
  useDesktopApiFixtures,
} from "./desktopApi";

export const accountId = mockDesktopUser.id;
export const personal = {
  serverId: "personal:" + accountId,
  id: "personal#2026-06-16T00:00:00.000Z",
};
export const guild = {
  serverId: "sample-studio",
  id: "channel-1#2026-06-16T00:00:00.000Z",
};
export function fixtureMeeting(
  key = personal,
  overrides: Partial<MeetingHistory> = {},
) {
  const row = createMeeting("fixture", {
    guildId: key.serverId,
    channelId_timestamp: key.id,
    status: "complete",
    meetingCreatorId: accountId,
    notes: "## Decisions\n\nMeet at noon.",
    meetingName: "Planning",
    ...(key.serverId === personal.serverId
      ? {
          ownershipScope: "personal",
          ownerUserId: accountId,
          channelId: "personal",
        }
      : {}),
    ...overrides,
  });
  getMockStore().meetingHistoryByGuild.set(key.serverId, [row]);
  return row;
}
export function guildFixture(overrides: Partial<MeetingHistory> = {}) {
  jest
    .spyOn(cache, "getGuildMemberCached")
    .mockResolvedValue({ user: { id: accountId }, roles: [] });
  jest.spyOn(attendees, "resolveAttendeeAccessEnabled").mockResolvedValue(true);
  return fixtureMeeting(guild, {
    participants: [{ id: accountId, username: "Member" }],
    ...overrides,
  });
}
export function useAction(path: string, scope: string) {
  const { approve, post } = useActions();
  let token: string;
  beforeEach(async () => {
    token = await approve("meetings:read " + scope);
  });
  return (body: unknown) => post(path, body, token);
}
export function useActions() {
  useDesktopApiFixtures();
  let http: ReturnType<typeof createDesktopServer>;
  beforeEach(() => {
    http = createDesktopServer();
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await closeServer(http.server);
  });
  const approve = async (scope?: string) =>
    (await authorizeDesktopToken(http.baseUrl, scope)).access_token;
  const post = (path: string, body: unknown, bearer?: string) =>
    fetch(http.baseUrl + "/api/desktop/" + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(bearer ? { Authorization: "Bearer " + bearer } : {}),
      },
      body: JSON.stringify(body),
    });
  return { approve, post, origin: () => http.baseUrl, app: () => http.app };
}
