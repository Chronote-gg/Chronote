/** @jest-environment node */
import { currentMember } from "../../testSupport/meetingReader";
import { resetMcpMeetingMocks } from "../../testSupport/mcpMeetingServiceMocks";
import { readGuildPrincipal } from "../guildHistoryAuthorityService";
import { createMeeting } from "../../testSupport/mcpMeetingFixture";
import { jest } from "@jest/globals";
import {
  getGuildMemberCached,
  listBotGuildsCached,
  listGuildChannelsCached,
  listGuildRolesCached,
} from "../discordCacheService";
import { checkUserMeetingAccess } from "../meetingAccessService";
import {
  getMeetingHistoryService,
  listMeetingsForGuildInRangeService,
  listRecentMeetingsForGuildService,
} from "../meetingHistoryService";
import {
  getMcpMeetingSummary,
  getMcpMeetingTranscript,
  listMcpMeetings,
} from "../mcpMeetingService";
import {
  getSnapshotBoolean,
  resolveConfigSnapshot,
} from "../unifiedConfigService";
import { fetchJsonFromS3 } from "../storageService";
import type { MeetingHistory } from "../../types/db";

describe("mcpMeetingService", () => {
  beforeEach(resetMcpMeetingMocks);

  it("skips inaccessible meetings while listing accessible ones", async () => {
    jest
      .mocked(listRecentMeetingsForGuildService)
      .mockResolvedValue([createMeeting("allowed"), createMeeting("blocked")]);
    jest.mocked(checkUserMeetingAccess).mockResolvedValueOnce({
      allowed: true,
      via: "attendee",
    });
    jest.mocked(checkUserMeetingAccess).mockResolvedValueOnce({
      allowed: false,
      missing: ["voice_connect"],
    });

    await expect(
      listMcpMeetings({ userId: "user-1", guildId: "guild-1" }),
    ).resolves.toMatchObject({
      meetings: [{ meetingId: "allowed", channelName: "Meeting Room" }],
    });
  });

  it("applies the meeting limit after access filtering", async () => {
    jest
      .mocked(listRecentMeetingsForGuildService)
      .mockResolvedValue([
        createMeeting("blocked"),
        createMeeting("allowed-1"),
        createMeeting("allowed-2"),
      ]);
    jest.mocked(checkUserMeetingAccess).mockResolvedValueOnce({
      allowed: false,
      missing: ["voice_connect"],
    });
    jest.mocked(checkUserMeetingAccess).mockResolvedValueOnce({
      allowed: true,
      via: "attendee",
    });
    jest.mocked(checkUserMeetingAccess).mockResolvedValueOnce({
      allowed: true,
      via: "attendee",
    });

    await expect(
      listMcpMeetings({ userId: "user-1", guildId: "guild-1", limit: 2 }),
    ).resolves.toMatchObject({
      meetings: [{ meetingId: "allowed-1" }, { meetingId: "allowed-2" }],
    });
    expect(listRecentMeetingsForGuildService).toHaveBeenCalledWith(
      "guild-1",
      10,
      { includeArchived: undefined, confirmCurrent: true },
    );
  });

  it("caps date-range scans before access filtering", async () => {
    jest.mocked(listMeetingsForGuildInRangeService).mockResolvedValue([]);

    await expect(
      listMcpMeetings({
        userId: "user-1",
        guildId: "guild-1",
        startDate: "2026-01-01T00:00:00.000Z",
        endDate: "2026-02-01T00:00:00.000Z",
        limit: 10,
      }),
    ).resolves.toEqual({ meetings: [] });
    expect(listMeetingsForGuildInRangeService).toHaveBeenCalledWith(
      "guild-1",
      "2026-01-01T00:00:00.000Z",
      "2026-02-01T00:00:00.000Z",
      50,
      true,
    );
  });

  it("returns an empty meeting list when the caller is no longer in the guild", async () => {
    jest
      .mocked(listRecentMeetingsForGuildService)
      .mockResolvedValue([createMeeting("meeting-1")]);
    jest.mocked(readGuildPrincipal).mockResolvedValue(false);

    await expect(
      listMcpMeetings({ userId: "user-1", guildId: "guild-1" }),
    ).resolves.toEqual({ meetings: [] });
    expect(checkUserMeetingAccess).not.toHaveBeenCalled();
  });

  it("returns an empty meeting list for non-positive direct service limits", async () => {
    await expect(
      listMcpMeetings({ userId: "user-1", guildId: "guild-1", limit: 0 }),
    ).resolves.toEqual({ meetings: [] });

    expect(listRecentMeetingsForGuildService).not.toHaveBeenCalled();
    expect(getGuildMemberCached).not.toHaveBeenCalled();
  });

  it("reuses guild membership and config checks while listing meetings", async () => {
    jest
      .mocked(listRecentMeetingsForGuildService)
      .mockResolvedValue([
        createMeeting("meeting-1"),
        createMeeting("meeting-2"),
      ]);
    jest.mocked(checkUserMeetingAccess).mockResolvedValue({
      allowed: true,
      via: "attendee",
    });

    await expect(
      listMcpMeetings({ userId: "user-1", guildId: "guild-1", limit: 2 }),
    ).resolves.toMatchObject({
      meetings: [{ meetingId: "meeting-1" }, { meetingId: "meeting-2" }],
    });

    expect(readGuildPrincipal).toHaveBeenCalledTimes(1);
    expect(resolveConfigSnapshot).toHaveBeenCalledTimes(1);
    expect(checkUserMeetingAccess).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      title: "rejects summary lookup when the caller passes a malformed id",
      id: "88951d91-4f0f-4897-950d-e9cd5454f944",
    },
    {
      title: "rejects summary lookup when the id timestamp is malformed",
      id: "channel-1#not-a-date",
    },
    {
      title:
        "rejects summary lookup when the id timestamp is parseable but not canonical ISO",
      id: "channel-1#2026-01-02",
    },
  ])("$title", async ({ id }) => {
    await expect(
      getMcpMeetingSummary({
        userId: "user-1",
        guildId: "guild-1",
        id,
      }),
    ).rejects.toMatchObject({
      code: "bad_request",
      message:
        "Use the meeting `id` returned by list tools in `channelId#ISO-timestamp` form.",
    });

    expect(getMeetingHistoryService).not.toHaveBeenCalled();
  });

  it.each([
    ["summary", getMcpMeetingSummary],
    ["transcript", getMcpMeetingTranscript],
  ] as const)(
    "treats an archived meeting as not found for the %s lookup",
    async (_name, lookup) => {
      jest.mocked(getMeetingHistoryService).mockResolvedValue(
        createMeeting("meeting-1", {
          guildId: "guild-1",
          channelId_timestamp: "channel-1#2026-01-02T00:00:00.000Z",
          archivedAt: "2026-01-03T00:00:00.000Z",
        }),
      );
      jest.mocked(checkUserMeetingAccess).mockResolvedValue({
        allowed: true,
        via: "attendee",
      });
      await expect(
        lookup({
          userId: "user-1",
          guildId: "guild-1",
          id: "channel-1#2026-01-02T00:00:00.000Z",
        }),
      ).rejects.toMatchObject({ code: "not_found" });
    },
  );

  it("loads a meeting summary by the list item id", async () => {
    const meeting = createMeeting("meeting-1", {
      guildId: "guild-1",
      channelId_timestamp: "channel-1#2026-01-02T00:00:00.000Z",
      notes: "Hello <@123>",
      summarySentence: "Met with <@123>",
      participants: [{ id: "123", username: "user1", displayName: "User 1" }],
      notesVersion: 3,
      notesChannelId: "notes-1",
      notesMessageIds: ["msg-1"],
    });
    jest.mocked(getMeetingHistoryService).mockResolvedValue(meeting);
    jest.mocked(checkUserMeetingAccess).mockResolvedValue({
      allowed: true,
      via: "attendee",
    });

    await expect(
      getMcpMeetingSummary({
        userId: "user-1",
        guildId: "guild-1",
        id: "channel-1#2026-01-02T00:00:00.000Z",
      }),
    ).resolves.toMatchObject({
      meeting: {
        id: "channel-1#2026-01-02T00:00:00.000Z",
        meetingId: "meeting-1",
        notes: "Hello @User 1",
        summarySentence: "Met with @User 1",
        notesVersion: 3,
        notesChannelId: "notes-1",
        notesMessageId: "msg-1",
      },
    });

    expect(getMeetingHistoryService).toHaveBeenCalledWith(
      "guild-1",
      "channel-1#2026-01-02T00:00:00.000Z",
    );
  });
});

describe("mcpMeetingService service account channel allowlist", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(readGuildPrincipal).mockResolvedValue(currentMember());
    jest.mocked(getGuildMemberCached).mockResolvedValue({ roles: [] });
    jest.mocked(listGuildChannelsCached).mockResolvedValue([
      { id: "channel-1", name: "Meeting Room", type: 2 },
      { id: "channel-2", name: "Board Room", type: 2 },
    ]);
    jest.mocked(checkUserMeetingAccess).mockResolvedValue({
      allowed: true,
      via: "attendee",
    });
  });

  it("drops meetings outside the allowlist before any access check runs", async () => {
    jest
      .mocked(listRecentMeetingsForGuildService)
      .mockResolvedValue([
        createMeeting("allowed", { channelId: "channel-1" }),
        createMeeting("blocked", { channelId: "channel-2" }),
      ]);

    await expect(
      listMcpMeetings({
        userId: "bot-1",
        guildId: "guild-1",
        restriction: { guildId: "guild-1", channelIds: ["channel-1"] },
      }),
    ).resolves.toMatchObject({ meetings: [{ meetingId: "allowed" }] });
    expect(checkUserMeetingAccess).toHaveBeenCalledTimes(1);
  });

  it("refuses a direct lookup outside the allowlist even when Discord would allow it", async () => {
    jest.mocked(getMeetingHistoryService).mockResolvedValue(
      createMeeting("blocked", {
        channelId: "channel-2",
        channelId_timestamp: "channel-2#2026-01-02T00:00:00.000Z",
      }),
    );

    await expect(
      getMcpMeetingSummary({
        userId: "bot-1",
        guildId: "guild-1",
        id: "channel-2#2026-01-02T00:00:00.000Z",
        restriction: { guildId: "guild-1", channelIds: ["channel-1"] },
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(checkUserMeetingAccess).not.toHaveBeenCalled();
  });

  it("refuses a transcript read outside the allowlist", async () => {
    jest.mocked(getMeetingHistoryService).mockResolvedValue(
      createMeeting("blocked", {
        channelId: "channel-2",
        channelId_timestamp: "channel-2#2026-01-02T00:00:00.000Z",
      }),
    );

    await expect(
      getMcpMeetingTranscript({
        userId: "bot-1",
        guildId: "guild-1",
        id: "channel-2#2026-01-02T00:00:00.000Z",
        restriction: { guildId: "guild-1", channelIds: ["channel-1"] },
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(fetchJsonFromS3).not.toHaveBeenCalled();
  });

  it("does not let attendee access outlive a permission change for a service account", async () => {
    // Voice participants are snapshotted without filtering bots, so a bot that
    // once sat in a channel would otherwise keep attendee access to it forever.
    const meeting = createMeeting("bot-attended", {
      channelId: "channel-1",
      participants: [{ id: "bot-1", username: "agent" }],
    });
    jest.mocked(listRecentMeetingsForGuildService).mockResolvedValue([meeting]);

    await listMcpMeetings({
      userId: "bot-1",
      guildId: "guild-1",
      restriction: { guildId: "guild-1" },
    });

    expect(checkUserMeetingAccess).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "restricted" }),
    );
  });

  it("keeps attendee access for an interactive token", async () => {
    jest
      .mocked(listRecentMeetingsForGuildService)
      .mockResolvedValue([createMeeting("attended")]);

    await listMcpMeetings({ userId: "user-1", guildId: "guild-1" });

    expect(checkUserMeetingAccess).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "browse" }),
    );
  });

  it("leaves reads unfiltered when the token carries no allowlist", async () => {
    jest
      .mocked(listRecentMeetingsForGuildService)
      .mockResolvedValue([
        createMeeting("first", { channelId: "channel-1" }),
        createMeeting("second", { channelId: "channel-2" }),
      ]);

    await expect(
      listMcpMeetings({ userId: "user-1", guildId: "guild-1" }),
    ).resolves.toMatchObject({
      meetings: [{ meetingId: "first" }, { meetingId: "second" }],
    });
  });
});

describe("mcpMeetingService transcripts", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getSnapshotBoolean).mockReturnValue(true);
    jest.mocked(readGuildPrincipal).mockResolvedValue(currentMember());
    jest.mocked(getGuildMemberCached).mockResolvedValue({ roles: [] });
    jest.mocked(listBotGuildsCached).mockResolvedValue([]);
    jest
      .mocked(listGuildChannelsCached)
      .mockResolvedValue([{ id: "channel-1", name: "Meeting Room", type: 2 }]);
    jest.mocked(listGuildRolesCached).mockResolvedValue([]);
  });

  function stubTranscriptMeeting(
    overrides: Pick<
      Partial<MeetingHistory>,
      "transcript" | "transcriptS3Key" | "participants"
    >,
  ) {
    const meeting = createMeeting("meeting-1", {
      guildId: "guild-1",
      channelId_timestamp: "channel-1#2026-01-02T00:00:00.000Z",
      ...overrides,
    });
    jest.mocked(getMeetingHistoryService).mockResolvedValue(meeting);
    jest.mocked(checkUserMeetingAccess).mockResolvedValue({
      allowed: true,
      via: "attendee",
    });
    return {
      userId: "user-1",
      guildId: meeting.guildId,
      id: meeting.channelId_timestamp,
    };
  }

  it("loads a transcript by the list item id", async () => {
    const request = stubTranscriptMeeting({
      transcriptS3Key: "transcripts/meeting-1.json",
      participants: [{ id: "123", username: "user1", displayName: "User 1" }],
    });
    jest.mocked(fetchJsonFromS3).mockResolvedValue({
      text: "Transcript for <@123>",
    });

    await expect(getMcpMeetingTranscript(request)).resolves.toMatchObject({
      meetingId: "meeting-1",
      id: "channel-1#2026-01-02T00:00:00.000Z",
      transcript: "Transcript for @User 1",
      transcriptAvailable: true,
      truncated: false,
      offset: 0,
    });
  });

  it("rejects transcript retrieval when server transcript access is disabled", async () => {
    const request = stubTranscriptMeeting({
      transcriptS3Key: "transcripts/meeting-1.json",
    });
    jest.mocked(getSnapshotBoolean).mockReturnValue(false);

    await expect(getMcpMeetingTranscript(request)).rejects.toMatchObject({
      code: "artifact_unavailable",
      message: "Transcript access is disabled for this server.",
    });
    expect(fetchJsonFromS3).not.toHaveBeenCalled();
  });

  it("returns a paged transcript slice when maxChars is provided", async () => {
    const request = stubTranscriptMeeting({
      transcript: "abcdefghijklmnopqrstuvwxyz",
    });

    await expect(
      getMcpMeetingTranscript({
        ...request,
        offset: 5,
        maxChars: 4,
      }),
    ).resolves.toMatchObject({
      transcript: "fghi",
      transcriptAvailable: true,
      offset: 5,
      totalChars: 26,
      truncated: true,
      nextOffset: 9,
    });
  });

  it("keeps transcript paging offsets stable whether or not roles resolve", async () => {
    const roleId = "300000000000000001";
    // Long enough that the mention sits inside the first page.
    const request = stubTranscriptMeeting({
      transcript: `ping <@&${roleId}> now and then keep talking for a while`,
    });
    const args = {
      ...request,
      offset: 0,
      maxChars: 30,
    };

    jest
      .mocked(listGuildRolesCached)
      .mockResolvedValue([{ id: roleId, name: "Design", permissions: "0" }]);
    const resolved = await getMcpMeetingTranscript(args);

    jest
      .mocked(listGuildRolesCached)
      .mockRejectedValue(new Error("rate limited"));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const degraded = await getMcpMeetingTranscript(args);

      // Offsets describe the stored transcript, so a client following
      // nextOffset is unaffected by role lookup succeeding or failing.
      expect(resolved.totalChars).toBe(degraded.totalChars);
      expect(resolved.nextOffset).toBe(degraded.nextOffset);
      expect(resolved.transcript).toContain("@Design");
      expect(degraded.transcript).toContain(`<@&${roleId}>`);
    } finally {
      warn.mockRestore();
    }
  });

  it("does not split a mention across transcript pages", async () => {
    const roleId = "300000000000000001";
    const transcript = `abcdefghij <@&${roleId}> tail text here`;
    const request = stubTranscriptMeeting({ transcript });
    jest
      .mocked(listGuildRolesCached)
      .mockResolvedValue([{ id: roleId, name: "Design", permissions: "0" }]);

    // maxChars lands in the middle of the mention token.
    const first = await getMcpMeetingTranscript({
      ...request,
      offset: 0,
      maxChars: 15,
    });

    expect(first.transcript).not.toContain("<@&");
    expect(first.transcript).toBe("abcdefghij ");

    const second = await getMcpMeetingTranscript({
      ...request,
      offset: first.nextOffset ?? 0,
      maxChars: 40,
    });

    // The whole mention lands on the next page and resolves cleanly.
    expect(second.transcript).toContain("@Design");
    expect(second.transcript).not.toContain(roleId);
  });

  it("clamps transcript offsets beyond the transcript length", async () => {
    const request = stubTranscriptMeeting({
      transcript: "short transcript",
    });

    await expect(
      getMcpMeetingTranscript({
        ...request,
        offset: 999,
        maxChars: 10,
      }),
    ).resolves.toMatchObject({
      transcript: "",
      transcriptAvailable: true,
      offset: 16,
      totalChars: 16,
      truncated: false,
      nextOffset: undefined,
    });
  });
});
