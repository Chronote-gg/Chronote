/** @jest-environment node */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  test,
} from "@jest/globals";
import "../deployment/coldNetworkGuard.cjs";
import { getMockUser, resetMockStore } from "../../src/repositories/mockStore";
import { config } from "../../src/services/configService";
import * as settings from "../../src/services/unifiedConfigService";
import * as guild from "../../src/services/guildAccessService";
import * as search from "../../src/services/meetingSearchService";
import { MeetingSearchError } from "../../src/types/meetingSearch";
import { buildCaller } from "../utils/trpcCaller";

const serverId = "example";
const id = "room#2026-01-01T10:00:00.000Z";
const input = { serverId, id };
const previous = config.mock.enabled;

describe("Ask meeting links", () => {
  beforeEach(() => {
    config.mock.enabled = true;
    resetMockStore();
    jest.spyOn(guild, "ensureUserInGuild").mockResolvedValue(true);
    jest
      .spyOn(guild, "ensureManageGuildWithUserToken")
      .mockResolvedValue(false);
    jest.spyOn(settings, "getSnapshotBoolean").mockReturnValue(true);
    jest.spyOn(search, "readMeetingNotesForUser").mockResolvedValue({
      meeting: input,
      startedAt: "2026-01-01T10:00:00.000Z",
      title: "Design review",
      notes: "Never return the body in a link preview.",
      notesRevision: "private",
      tags: ["private"],
      archived: false,
      transcriptAvailable: true,
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    resetMockStore();
    config.mock.enabled = previous;
  });

  test("looks up exactly one meeting in the signed-in member's server and returns only the context label", async () => {
    const result = await buildCaller().ask.linkedMeeting(input);
    expect(result).toStrictEqual({
      id,
      title: "Design review",
      timestamp: "2026-01-01T10:00:00.000Z",
    });
    expect(search.readMeetingNotesForUser).toHaveBeenCalledWith(
      {
        userId: getMockUser().id,
        serverIds: [serverId],
        scope: { kind: "guild", serverId },
      },
      { meeting: input },
      expect.any(AbortSignal),
    );
  });

  test("rejects anonymous users, nonmembers and members without Ask before reading a title", async () => {
    await expect(
      buildCaller(null).ask.linkedMeeting(input),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    jest.mocked(guild.ensureUserInGuild).mockResolvedValueOnce(false);
    await expect(buildCaller().ask.linkedMeeting(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    jest.mocked(settings.getSnapshotBoolean).mockReturnValue(false);
    await expect(buildCaller().ask.linkedMeeting(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(search.readMeetingNotesForUser).not.toHaveBeenCalled();
  });

  test("a removed meeting and a revoked grant do not expose the previous title", async () => {
    jest
      .mocked(search.readMeetingNotesForUser)
      .mockRejectedValue(
        new MeetingSearchError("not_available", "Meeting unavailable."),
      );
    await expect(buildCaller().ask.linkedMeeting(input)).resolves.toBeNull();
  });

  test("rejects supplied account, cross-server and oversized meeting fields", async () => {
    const caller = buildCaller();
    for (const malformed of [
      { ...input, userId: "another" },
      { ...input, meeting: { serverId: "other", id } },
      { ...input, id: "x".repeat(257) },
    ]) {
      await expect(caller.ask.linkedMeeting(malformed)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    }
    expect(search.readMeetingNotesForUser).not.toHaveBeenCalled();
  });
});
