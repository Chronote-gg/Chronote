/** @jest-environment node */
import {
  createRouterMeeting,
  routerMeetingId as meetingId,
  stubRouterNotes,
} from "./meetingsRouter.fixture";
import { beforeEach, describe, expect, test, jest } from "@jest/globals";
import { recoveryMeetingDetailHistory } from "./recoveryMeetingDetail.fixture";
import { registerMeetingChaptersDetailTests } from "./meetingChaptersDetail.tests";
import { registerMeetingUpdateDeliveryDetailTests } from "./meetingUpdateDeliveryDetail.tests";
import { updateMeeting } from "../../src/services/meetingUpdateService";
import {
  savedUpdate,
  expectSavedUpdateAcknowledgment,
} from "./meetingUpdateResult.fixture";
import type { FeedbackRecord } from "../../src/types/db";
import { DiscordApiError } from "../../src/services/discordService";
import type { MeetingEvent } from "../../src/types/meetingTimeline";
import { getMockUser } from "../../src/repositories/mockStore";
import {
  ensureManageGuildWithUserToken,
  ensureUserInGuild,
} from "../../src/services/guildAccessService";
import {
  getMeetingHistoryService,
  updateMeetingArchiveService,
} from "../../src/services/meetingHistoryService";
import { buildMeetingTimelineEventsFromHistory } from "../../src/services/meetingTimelineService";
import { getMeetingSummaryFeedback } from "../../src/services/summaryFeedbackService";
import {
  fetchJsonFromS3,
  getSignedObjectUrl,
} from "../../src/services/storageService";
import {
  ensureUserCanManageChannel,
  ensureUserCanViewChannel,
} from "../../src/services/discordPermissionsService";
import { ensureUserCanAccessMeeting } from "../../src/services/meetingAccessService";
import { checkUserMeetingAccess } from "../../src/services/meetingAccessService";
import { resolveMeetingArtifactAccess } from "../../src/services/meetingArtifactAccessService";
import { listGuildChannelsCached } from "../../src/services/discordCacheService";
import { buildCaller } from "../utils/trpcCaller";
import {
  deleteMeetingPermanently,
  MeetingArtifactsUnmatched,
  MeetingDeletionRefused,
  MeetingDeletionTimedOut,
  MeetingDiscordUnreachable,
  MeetingNotFoundForDeletion,
} from "../../src/services/meetingDeletionService";

describe("meetings router detail", () => {
  const mockedEnsureManageGuild = jest.mocked(ensureManageGuildWithUserToken);
  const mockedEnsureUserInGuild = jest.mocked(ensureUserInGuild);
  const mockedGetMeetingHistory = jest.mocked(getMeetingHistoryService);
  const mockedFetchJsonFromS3 = jest.mocked(fetchJsonFromS3);
  const mockedGetSignedObjectUrl = jest.mocked(getSignedObjectUrl);
  const mockedBuildTimeline = jest.mocked(
    buildMeetingTimelineEventsFromHistory,
  );
  const mockedGetSummaryFeedback = jest.mocked(getMeetingSummaryFeedback);
  const mockedEnsureMeetingAccess = jest.mocked(ensureUserCanAccessMeeting);
  const mockedCheckMeetingAccess = jest.mocked(checkUserMeetingAccess);
  const mockedListGuildChannels = jest.mocked(listGuildChannelsCached);
  const mockedResolveMeetingArtifactAccess = jest.mocked(
    resolveMeetingArtifactAccess,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    // The real builder always returns an array, and the detail route maps over
    // it to resolve mentions in event text.
    mockedBuildTimeline.mockReturnValue([]);
    mockedEnsureManageGuild.mockResolvedValue(true);
    mockedEnsureUserInGuild.mockResolvedValue(true);
    mockedEnsureMeetingAccess.mockResolvedValue(true);
    mockedCheckMeetingAccess.mockResolvedValue({
      allowed: true,
      via: "channel_permissions",
    });
    mockedListGuildChannels.mockResolvedValue([
      { id: "channel-1", name: "voice", type: 2 },
    ]);
    mockedResolveMeetingArtifactAccess.mockResolvedValue({
      transcriptAccessEnabled: true,
      audioAccessEnabled: true,
    });
  });

  registerMeetingChaptersDetailTests();
  registerMeetingUpdateDeliveryDetailTests((row) => {
    mockedGetMeetingHistory.mockResolvedValue(row);
  });

  test("opens a selected meeting without disclosing the server library", async () => {
    mockedGetMeetingHistory.mockResolvedValue(
      createRouterMeeting({
        notes: "Reader copy",
        audioS3Key: "audio/file",
        notesChannelId: "text-1",
        readerRoleIds: ["reader"],
      }),
    );
    mockedCheckMeetingAccess.mockResolvedValueOnce({
      allowed: true,
      via: "meeting_role",
      scope: "meeting",
    });
    const input = { serverId: "guild-1", meetingId };
    const result = await buildCaller().meetings.openLink(input);
    expect(result).toMatchObject({
      accessScope: "meeting",
      meeting: {
        notes: "Reader copy",
        audioUrl: expect.stringContaining("/api/meetings/"),
      },
    });
    expect(result.meeting).not.toHaveProperty("notesChannelId");
    expect(result.meeting).not.toHaveProperty("updateDelivery");
    expect(mockedCheckMeetingAccess).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "direct" }),
    );
    expect(mockedListGuildChannels).not.toHaveBeenCalled();
    expect(mockedGetSummaryFeedback).not.toHaveBeenCalled();
    mockedCheckMeetingAccess.mockResolvedValue({ allowed: false, missing: [] });
    await expect(buildCaller().meetings.detail(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mockedCheckMeetingAccess).toHaveBeenLastCalledWith(
      expect.objectContaining({ purpose: "browse" }),
    );
    await expect(buildCaller().meetings.openLink(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  test("sends a library reader to the drawer without fetching artifacts twice", async () => {
    mockedGetMeetingHistory.mockResolvedValue(
      createRouterMeeting({ transcriptS3Key: "key" }),
    );
    const result = await buildCaller().meetings.openLink({
      serverId: "guild-1",
      meetingId,
    });
    expect(result).toEqual({ accessScope: "server" });
    expect(mockedFetchJsonFromS3).not.toHaveBeenCalled();
  });

  test("returns transcript, audio url, and summary feedback", async () => {
    const history = createRouterMeeting({
      participants: [{ id: "user-1", username: "Tester" }],
      notes: "Summary: weekly sync",
      transcriptS3Key: "transcripts/meeting-1.json",
      audioS3Key: "audio/meeting-1.mp3",
    });

    const transcriptPayload = { text: "Transcript text" };
    const events: MeetingEvent[] = [
      {
        id: "event-1",
        type: "voice",
        time: "2025-01-01T00:10:00.000Z",
        text: "Hello team",
      },
    ];

    mockedGetMeetingHistory.mockResolvedValue(history);
    mockedFetchJsonFromS3.mockResolvedValueOnce(transcriptPayload);
    mockedGetSignedObjectUrl.mockResolvedValue("https://example.com/audio.mp3");
    mockedBuildTimeline.mockReturnValue(events);
    const feedback: FeedbackRecord = {
      pk: "pk",
      sk: "sk",
      type: "feedback",
      targetType: "meeting_summary",
      targetId: meetingId,
      guildId: "guild-1",
      channelId: "channel-1",
      rating: "down",
      source: "web",
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-01-01T00:00:00.000Z",
      userId: getMockUser().id,
    };
    mockedGetSummaryFeedback.mockResolvedValue(feedback);

    const result = await buildCaller().meetings.detail({
      serverId: "guild-1",
      meetingId,
    });

    expect(result.meeting.transcript).toBe("Transcript text");
    expect(result.meeting.audioUrl).toBe(
      "/api/meetings/guild-1/" + encodeURIComponent(meetingId) + "/audio",
    );
    expect(mockedGetSignedObjectUrl).not.toHaveBeenCalled();
    expect(result.meeting.summaryFeedback).toBe("down");
    expect(result.meeting.events).toEqual(events);
    expect(mockedGetSummaryFeedback).toHaveBeenCalledWith({
      channelIdTimestamp: meetingId,
      userId: getMockUser().id,
    });
  });

  test("returns saved processing outcomes and duration after recovery needs review", async () => {
    const history = recoveryMeetingDetailHistory(meetingId);
    mockedGetMeetingHistory.mockResolvedValue(history);

    const result = await buildCaller().meetings.detail({
      serverId: "guild-1",
      meetingId,
    });

    expect(result.meeting.status).toBe("interrupted");
    expect(result.meeting.duration).toBe(60);
    expect(result.meeting.recoveryNotice).toContain("Recovery needs review");
    expect(result.meeting.processing).toEqual(history.processing);
    expect(result.meeting.notes).toBe("");
    expect(mockedCheckMeetingAccess).toHaveBeenCalled();
  });

  test("withholds transcript and audio when server artifact access is disabled", async () => {
    mockedGetMeetingHistory.mockResolvedValue(
      createRouterMeeting({
        notes: "Summary remains available",
        transcriptS3Key: "transcripts/meeting-1.json",
        audioS3Key: "audio/meeting-1.mp3",
      }),
    );
    mockedResolveMeetingArtifactAccess.mockResolvedValue({
      transcriptAccessEnabled: false,
      audioAccessEnabled: false,
    });

    const result = await buildCaller().meetings.detail({
      serverId: "guild-1",
      meetingId,
    });

    expect(result.meeting).toMatchObject({
      notes: "Summary remains available",
      transcript: "",
      transcriptAccessEnabled: false,
      audioUrl: undefined,
      audioAccessEnabled: false,
      events: [],
    });
    expect(mockedFetchJsonFromS3).not.toHaveBeenCalled();
    expect(mockedGetSignedObjectUrl).not.toHaveBeenCalled();
    expect(mockedBuildTimeline).not.toHaveBeenCalled();
  });

  test("throws NOT_FOUND when meeting history is missing", async () => {
    mockedGetMeetingHistory.mockResolvedValue(undefined);

    await expect(
      buildCaller().meetings.detail({
        serverId: "guild-1",
        meetingId: "missing-meeting",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("uses meeting access checks without requiring current guild membership", async () => {
    const history = createRouterMeeting({
      participants: [{ id: getMockUser().id, username: "Tester" }],
      notes: "Summary: private sync",
    });
    mockedEnsureUserInGuild.mockResolvedValue(false);
    mockedGetMeetingHistory.mockResolvedValue(history);

    const result = await buildCaller().meetings.detail({
      serverId: "guild-1",
      meetingId,
    });

    expect(result.meeting.id).toBe(meetingId);
    expect(mockedEnsureUserInGuild).not.toHaveBeenCalled();
    expect(mockedCheckMeetingAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        guildId: "guild-1",
        meeting: history,
        userId: getMockUser().id,
      }),
    );
  });

  test("throws FORBIDDEN when meeting access denies the direct detail request", async () => {
    mockedGetMeetingHistory.mockResolvedValue(
      createRouterMeeting({ notes: "Summary: private sync" }),
    );
    mockedCheckMeetingAccess.mockResolvedValueOnce({
      allowed: false,
      missing: ["voice_connect"],
    });

    await expect(
      buildCaller().meetings.detail({
        serverId: "guild-1",
        meetingId,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  test.each([
    { status: "complete" as const, refusal: null },
    {
      status: "processing" as const,
      refusal: expect.stringContaining("processed"),
    },
  ])(
    "detail reports why a $status meeting cannot be deleted",
    async ({ status, refusal }) => {
      mockedGetMeetingHistory.mockResolvedValue(
        createRouterMeeting({ status }),
      );
      const result = await buildCaller().meetings.detail({
        serverId: "guild-1",
        meetingId,
      });
      expect(result.meeting.deleteRefusal).toEqual(refusal);
    },
  );

  test("uses the channel ID when detail cannot resolve the channel name", async () => {
    mockedGetMeetingHistory.mockResolvedValue(createRouterMeeting());
    mockedListGuildChannels.mockRejectedValueOnce(new Error("unavailable"));

    const result = await buildCaller().meetings.detail({
      serverId: "guild-1",
      meetingId,
    });
    expect(result.meeting.channelName).toBe("channel-1");
  });

  test("reports Discord rate limits before reading meeting artifacts", async () => {
    mockedGetMeetingHistory.mockResolvedValue(
      createRouterMeeting({ transcriptS3Key: "transcript.json" }),
    );
    mockedListGuildChannels.mockRejectedValueOnce(
      new DiscordApiError(429, "slow down"),
    );

    await expect(
      buildCaller().meetings.detail({ serverId: "guild-1", meetingId }),
    ).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      message: "Discord rate limited. Please retry.",
    });
    expect(mockedResolveMeetingArtifactAccess).not.toHaveBeenCalled();
    expect(mockedFetchJsonFromS3).not.toHaveBeenCalled();
  });
});

describe("meetings metadata access", () => {
  const archive = jest.mocked(updateMeetingArchiveService);
  const manageGuild = jest.mocked(ensureManageGuildWithUserToken);
  const getHistory = jest.mocked(getMeetingHistoryService);
  beforeEach(() => {
    jest.resetAllMocks();
    archive.mockResolvedValue(true);
  });

  test.each([
    { allowed: false, code: "FORBIDDEN" },
    { allowed: null, code: "TOO_MANY_REQUESTS" },
  ])(
    "rejects guild metadata changes with $code when the Manage Server check returns $allowed",
    async ({ allowed, code }) => {
      getHistory.mockResolvedValue(createRouterMeeting());
      manageGuild.mockResolvedValue(allowed);
      const caller = buildCaller().meetings;
      const target = { serverId: "guild-1", meetingId };
      await expect(
        caller.setArchived({ ...target, archived: true }),
      ).rejects.toMatchObject({ code });
      await expect(
        caller.rename({ ...target, meetingName: "Review" }),
      ).rejects.toMatchObject({ code });
      expect(archive).not.toHaveBeenCalled();
      expect(updateMeeting).not.toHaveBeenCalled();
    },
  );

  test("server settings authority alone cannot rename or archive an unreadable meeting", async () => {
    getHistory.mockResolvedValue(createRouterMeeting());
    manageGuild.mockResolvedValue(true);
    jest
      .mocked(checkUserMeetingAccess)
      .mockResolvedValue({ allowed: false, missing: [] });
    const caller = buildCaller().meetings;
    const target = { serverId: "guild-1", meetingId };
    await expect(
      caller.setArchived({ ...target, archived: true }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.rename({ ...target, meetingName: "Review" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(archive).not.toHaveBeenCalled();
    expect(updateMeeting).not.toHaveBeenCalled();
  });

  test("only the personal owner can archive with the current access version", async () => {
    const user = getMockUser();
    const serverId = "personal:" + user.id;
    getHistory.mockResolvedValue(
      createRouterMeeting({
        guildId: serverId,
        ownerUserId: user.id,
        accessVersion: 8,
      }),
    );
    const input = { serverId, meetingId, archived: true };
    await expect(
      buildCaller({ ...user, id: "other" }).meetings.setArchived(input),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(archive).not.toHaveBeenCalled();
    await expect(
      buildCaller(user).meetings.setArchived(input),
    ).resolves.toEqual({ ok: true });
    expect(archive).toHaveBeenCalledWith({
      guildId: serverId,
      channelId_timestamp: meetingId,
      archived: true,
      archivedByUserId: user.id,
      expectedAccessVersion: 8,
    });
    expect(manageGuild).not.toHaveBeenCalled();
  });
});

describe("meetings delete mutation", () => {
  const remove = jest.mocked(deleteMeetingPermanently);
  const manageGuild = jest.mocked(ensureManageGuildWithUserToken);
  const getHistory = jest.mocked(getMeetingHistoryService);
  const access = jest.mocked(checkUserMeetingAccess);
  const target = { serverId: "guild-1", meetingId };
  beforeEach(() => {
    jest.resetAllMocks();
    remove.mockResolvedValue(undefined);
    getHistory.mockResolvedValue(createRouterMeeting());
    manageGuild.mockResolvedValue(true);
    access.mockResolvedValue({ allowed: true, via: "channel_permissions" });
  });

  test("deletes a server meeting for a Manage Server reader", async () => {
    const user = getMockUser();
    await expect(buildCaller(user).meetings.delete(target)).resolves.toEqual({
      ok: true,
    });
    expect(remove).toHaveBeenCalledWith({
      guildId: "guild-1",
      channelIdTimestamp: meetingId,
      userId: user.id,
    });
  });

  test.each([
    { allowed: false, code: "FORBIDDEN" },
    { allowed: null, code: "TOO_MANY_REQUESTS" },
  ])(
    "refuses with $code when Manage Server returns $allowed",
    async ({ allowed, code }) => {
      manageGuild.mockResolvedValue(allowed);
      await expect(buildCaller().meetings.delete(target)).rejects.toMatchObject(
        { code },
      );
      expect(remove).not.toHaveBeenCalled();
    },
  );

  test("only the personal owner can delete a personal meeting", async () => {
    const user = getMockUser();
    const serverId = "personal:" + user.id;
    getHistory.mockResolvedValue(
      createRouterMeeting({ guildId: serverId, ownerUserId: user.id }),
    );
    await expect(
      buildCaller({ ...user, id: "other" }).meetings.delete({
        serverId,
        meetingId,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(remove).not.toHaveBeenCalled();
    await buildCaller(user).meetings.delete({ serverId, meetingId });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(manageGuild).not.toHaveBeenCalled();
  });

  test.each([
    {
      error: new MeetingDeletionRefused("Still recording."),
      code: "CONFLICT",
      message: "Still recording.",
    },
    {
      error: new MeetingDeletionTimedOut(),
      code: "CONFLICT",
      message:
        "Deleting is taking longer than expected. Delete again to finish.",
    },
    {
      error: new MeetingArtifactsUnmatched(
        "Meeting artifact is outside its folder",
      ),
      code: "INTERNAL_SERVER_ERROR",
      message:
        "This meeting's stored files could not be matched safely, so nothing more was deleted. Contact support.",
    },
    {
      error: new MeetingDiscordUnreachable(),
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Chronote could not reach Discord to remove this meeting's posts. Nothing more was deleted. Contact support.",
    },
    {
      error: new MeetingNotFoundForDeletion(),
      code: "NOT_FOUND",
      message: "Meeting not found",
    },
  ])("maps $error.name to $code", async ({ error, code, message }) => {
    remove.mockRejectedValueOnce(error);
    await expect(buildCaller().meetings.delete(target)).rejects.toMatchObject({
      code,
      message,
    });
  });

  test("a meeting the reader cannot find is not found before any deletion", async () => {
    getHistory.mockResolvedValue(undefined);
    await expect(buildCaller().meetings.delete(target)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("meetings updateNotes mutation", () => {
  const mockedEnsureUserInGuild = jest.mocked(ensureUserInGuild);
  const mockedEnsureUserCanViewChannel = jest.mocked(ensureUserCanViewChannel);
  const mockedEnsureUserCanManageChannel = jest.mocked(
    ensureUserCanManageChannel,
  );
  const mockedCheckMeetingAccess = jest.mocked(checkUserMeetingAccess);
  const mockedUpdateMeeting = jest.mocked(updateMeeting);

  beforeEach(() => {
    jest.resetAllMocks();
    mockedEnsureUserInGuild.mockResolvedValue(true);
    mockedEnsureUserCanViewChannel.mockResolvedValue(true);
    mockedEnsureUserCanManageChannel.mockResolvedValue(true);
    mockedCheckMeetingAccess.mockResolvedValue({
      allowed: true,
      via: "channel_permissions",
    });
    mockedUpdateMeeting.mockResolvedValue(savedUpdate());
  });

  test("saves notes for the meeting starter", async () => {
    const user = getMockUser();
    stubRouterNotes({ meetingCreatorId: user.id, notesVersion: 3 });

    const delta = { ops: [{ insert: "Hello\n" }] };
    const result = await buildCaller(user).meetings.updateNotes({
      serverId: "guild-1",
      meetingId,
      delta,
      expectedPreviousVersion: 3,
    });

    expectSavedUpdateAcknowledgment(result);
    expect(updateMeeting).toHaveBeenCalled();
    expect(mockedUpdateMeeting).toHaveBeenCalledWith(
      expect.objectContaining({
        key: { guildId: "guild-1", channelId_timestamp: meetingId },
        mutation: { kind: "notes", notes: "Hello", notesDelta: delta },
        actor: { editedBy: user.id },
        notesEdit: { expectedNotesVersion: 3, source: { type: "web_editor" } },
      }),
    );
  });

  test("rejects version mismatch with CONFLICT", async () => {
    const user = getMockUser();
    stubRouterNotes({ meetingCreatorId: user.id, notesVersion: 3 });

    await expect(
      buildCaller(user).meetings.updateNotes({
        serverId: "guild-1",
        meetingId,
        delta: { ops: [{ insert: "Hello\n" }] },
        expectedPreviousVersion: 2,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    expect(mockedUpdateMeeting).not.toHaveBeenCalled();
  });

  test("forbids non-owner edits when not auto-recorded", async () => {
    stubRouterNotes({
      meetingCreatorId: "someone-else",
      isAutoRecording: false,
      notesVersion: 3,
    });

    await expect(
      buildCaller().meetings.updateNotes({
        serverId: "guild-1",
        meetingId,
        delta: { ops: [{ insert: "Hello\n" }] },
        expectedPreviousVersion: 3,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  test("allows ManageChannel edits when auto-recorded", async () => {
    const user = getMockUser();
    stubRouterNotes({
      meetingCreatorId: "someone-else",
      isAutoRecording: true,
      notesVersion: 1,
    });

    const result = await buildCaller(user).meetings.updateNotes({
      serverId: "guild-1",
      meetingId,
      delta: { ops: [{ insert: "Hello\n" }] },
      expectedPreviousVersion: 1,
    });

    expectSavedUpdateAcknowledgment(result);
    expect(mockedEnsureUserCanManageChannel).toHaveBeenCalled();
  });

  test.each([
    {
      title: "rejects oversized delta payload",
      insert: "a".repeat(100_000),
      message: "Notes content is too large to save.",
    },
    {
      title: "rejects empty markdown output",
      insert: "\n",
      message: "Notes cannot be empty.",
    },
  ])("$title", async ({ insert, message }) => {
    const user = getMockUser();
    stubRouterNotes({ meetingCreatorId: user.id, notesVersion: 1 });

    await expect(
      buildCaller(user).meetings.updateNotes({
        serverId: "guild-1",
        meetingId,
        delta: { ops: [{ insert }] },
        expectedPreviousVersion: 1,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message });
    expect(mockedUpdateMeeting).not.toHaveBeenCalled();
  });
});

describe("meetings importNotes mutation", () => {
  const mockedEnsureUserInGuild = jest.mocked(ensureUserInGuild);
  const mockedGetMeetingHistory = jest.mocked(getMeetingHistoryService);
  const mockedCheckMeetingAccess = jest.mocked(checkUserMeetingAccess);
  const mockedUpdateMeeting = jest.mocked(updateMeeting);

  beforeEach(() => {
    jest.resetAllMocks();
    mockedEnsureUserInGuild.mockResolvedValue(true);
    mockedCheckMeetingAccess.mockResolvedValue({
      allowed: true,
      via: "channel_permissions",
    });
    mockedUpdateMeeting.mockResolvedValue(savedUpdate());
  });

  test("saves imported notes with HTTP source metadata", async () => {
    const user = getMockUser();
    stubRouterNotes({ meetingCreatorId: user.id, notesVersion: 3 });

    const result = await buildCaller(user).meetings.importNotes({
      serverId: "guild-1",
      meetingId,
      notes: "Imported notes",
      mode: "replace",
      sourceName: "External notes",
      sourceUrl: "https://example.com/notes",
      expectedPreviousVersion: 3,
    });

    expectSavedUpdateAcknowledgment(result);
    expect(mockedUpdateMeeting).toHaveBeenCalledWith(
      expect.objectContaining({
        key: { guildId: "guild-1", channelId_timestamp: meetingId },
        mutation: { kind: "notes", notes: "Imported notes", notesDelta: null },
        actor: { editedBy: user.id },
        notesEdit: {
          expectedNotesVersion: 3,
          source: {
            type: "manual_import",
            importMode: "replace",
            sourceName: "External notes",
            sourceUrl: "https://example.com/notes",
          },
        },
      }),
    );
  });

  test("rejects non-http source URLs", async () => {
    await expect(
      buildCaller().meetings.importNotes({
        serverId: "guild-1",
        meetingId: "channel-1#2025-01-01T00:00:00.000Z",
        notes: "Imported notes",
        mode: "replace",
        sourceUrl: "javascript:alert(1)",
        expectedPreviousVersion: 1,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(mockedGetMeetingHistory).not.toHaveBeenCalled();
    expect(mockedUpdateMeeting).not.toHaveBeenCalled();
  });
});
