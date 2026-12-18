import { auditMeetingAccess } from "../../src/services/meetingAccessAudit";
import { resolveMeetingArtifactAccess } from "../../src/services/meetingArtifactAccessService";
jest.mock("../../src/services/meetingAccessAudit", () => ({
  auditMeetingAccess: jest.fn(),
}));
jest.mock("../../src/services/meetingArtifactAccessService", () => ({
  resolveMeetingArtifactAccess: jest.fn(),
}));
import { currentMember } from "../../src/testSupport/meetingReader";
import { readGuildPrincipal } from "../../src/services/guildHistoryAuthorityService";
import { checkUserMeetingAccess } from "../../src/services/meetingAccessService";
jest.mock("../../src/services/guildHistoryAuthorityService", () => ({
  readGuildPrincipal: jest.fn(),
}));
jest.mock("../../src/services/meetingAccessService", () => ({
  ...jest.requireActual<object>("../../src/services/meetingAccessService"),
  checkUserMeetingAccess: jest.fn(),
}));
jest.mock("../../src/services/discordService", () => ({
  ...jest.requireActual<object>("../../src/services/discordService"),
  listGuildChannels: async () => [],
}));
import type { Request, Response } from "express";
import type { MeetingHistory } from "../../src/types/db";
import { getMockUser } from "../../src/repositories/mockStore";
import { appRouter } from "../../src/trpc/router";
import {
  ensureBotInGuild,
  ensureUserInGuild,
} from "../../src/services/guildAccessService";
import { ensureUserCanManageChannel } from "../../src/services/discordPermissionsService";
import {
  getSnapshotEnum,
  resolveConfigSnapshot,
} from "../../src/services/unifiedConfigService";
import { getMeetingHistoryService } from "../../src/services/meetingHistoryService";
import {
  buildSharedMeetingPayloadService,
  type SharedMeetingPayload,
} from "../../src/services/meetingSharePayloadService";
import {
  getMeetingShareRecordByShareIdService,
  getMeetingShareStateForMeetingService,
  setMeetingShareVisibilityService,
} from "../../src/services/meetingShareService";

jest.mock("../../src/services/guildAccessService", () => ({
  ensureUserInGuild: jest.fn(),
  ensureBotInGuild: jest.fn(),
}));

jest.mock("../../src/services/discordPermissionsService", () => ({
  ensureUserCanManageChannel: jest.fn(),
}));

jest.mock("../../src/services/unifiedConfigService", () => ({
  resolveConfigSnapshot: jest.fn(),
  getSnapshotEnum: jest.fn(),
}));

jest.mock("../../src/services/meetingHistoryService", () => ({
  getMeetingHistoryService: jest.fn(),
  listRecentMeetingsForGuildService: jest.fn(),
  updateMeetingNotesService: jest.fn(),
  updateMeetingArchiveService: jest.fn(),
  updateMeetingNameService: jest.fn(),
}));

jest.mock("../../src/services/meetingSharePayloadService", () => ({
  buildSharedMeetingPayloadService: jest.fn(),
}));

jest.mock("../../src/services/meetingShareService", () => ({
  getMeetingShareRecordByShareIdService: jest.fn(),
  getMeetingShareStateForMeetingService: jest.fn(),
  setMeetingShareVisibilityService: jest.fn(),
}));

const buildCaller = (user = getMockUser()) =>
  appRouter.createCaller({
    req: { session: {} } as Request,
    res: { setHeader: jest.fn() } as unknown as Response,
    user,
  });

const buildMeeting = (
  overrides: Partial<MeetingHistory> = {},
): MeetingHistory => ({
  guildId: "guild-1",
  channelId_timestamp: "channel-1#2025-01-01T00:00:00.000Z",
  meetingId: "meeting-1",
  channelId: "channel-1",
  timestamp: "2025-01-01T00:00:00.000Z",
  participants: [{ id: "user-1", username: "Tester" }],
  duration: 120,
  transcribeMeeting: true,
  generateNotes: true,
  notes: "# Notes",
  ...overrides,
});

const sharedPayload: SharedMeetingPayload = {
  meeting: {
    title: "Weekly sync",
    timestamp: "2025-01-01T00:00:00.000Z",
    duration: 120,
    tags: [],
    notes: "# Notes",
    transcript: "hello",
    attendees: ["Tester"],
    events: [],
  },
};

describe("meetingShares router", () => {
  const mockedEnsureUserInGuild = jest.mocked(ensureUserInGuild);
  const mockedEnsureBotInGuild = jest.mocked(ensureBotInGuild);
  const principal = jest.mocked(readGuildPrincipal);
  const mockedEnsureUserCanManageChannel = jest.mocked(
    ensureUserCanManageChannel,
  );
  const read = jest.mocked(checkUserMeetingAccess);
  const mockedResolveConfigSnapshot = jest.mocked(resolveConfigSnapshot);
  const mockedGetSnapshotEnum = jest.mocked(getSnapshotEnum);
  const mockedGetMeetingHistory = jest.mocked(getMeetingHistoryService);
  const mockedBuildSharedPayload = jest.mocked(
    buildSharedMeetingPayloadService,
  );
  const mockedGetShareById = jest.mocked(getMeetingShareRecordByShareIdService);
  const mockedGetShareState = jest.mocked(
    getMeetingShareStateForMeetingService,
  );
  const mockedSetVisibility = jest.mocked(setMeetingShareVisibilityService);

  beforeEach(() => {
    jest.resetAllMocks();
    mockedEnsureUserInGuild.mockResolvedValue(true);
    mockedEnsureBotInGuild.mockResolvedValue(true);
    principal.mockResolvedValue({ ...currentMember(), canManage: true });
    mockedEnsureUserCanManageChannel.mockResolvedValue(true);
    read.mockResolvedValue({ allowed: true, via: "attendee", scope: "server" });
    mockedResolveConfigSnapshot.mockResolvedValue({
      values: {},
      missingRequired: [],
      experimentalEnabled: false,
    });
    mockedGetSnapshotEnum.mockReturnValue("public");
    mockedGetMeetingHistory.mockResolvedValue(buildMeeting());
    mockedBuildSharedPayload.mockResolvedValue(sharedPayload);
    jest.mocked(resolveMeetingArtifactAccess).mockResolvedValue({
      transcriptAccessEnabled: true,
      audioAccessEnabled: false,
    });
    mockedGetShareById.mockResolvedValue({
      pk: "GUILD#guild-1",
      sk: "SHARE#share-1",
      type: "meetingShare",
      guildId: "guild-1",
      meetingId: "meeting-1",
      shareId: "share-1",
      visibility: "server",
      sharedAt: "2025-01-01T00:00:00.000Z",
      sharedByUserId: "user-1",
      sharedByTag: "tester",
    });
    mockedGetShareState.mockResolvedValue({
      visibility: "server",
      shareId: "share-1",
      rotated: false,
      sharedAt: "2025-01-01T00:00:00.000Z",
      sharedByUserId: "user-1",
      sharedByTag: "tester",
    });
    mockedSetVisibility.mockResolvedValue({
      visibility: "server",
      shareId: "share-2",
      rotated: true,
      sharedAt: "2025-01-01T00:00:00.000Z",
      sharedByUserId: "user-1",
      sharedByTag: "tester",
    });
  });

  test("rejects new public sharing even when acknowledged", async () => {
    mockedGetSnapshotEnum.mockReturnValue("public");

    await expect(
      buildCaller().meetingShares.setVisibility({
        serverId: "guild-1",
        meetingId: "meeting-1",
        visibility: "public",
        acknowledgePublic: true,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mockedSetVisibility).not.toHaveBeenCalled();
  });

  test("rotate downgrades existing public links to server when policy is server", async () => {
    mockedGetSnapshotEnum.mockReturnValue("server");
    mockedGetShareState.mockResolvedValue({
      visibility: "public",
      shareId: "share-public",
      rotated: false,
    });

    await buildCaller().meetingShares.rotate({
      serverId: "guild-1",
      meetingId: "meeting-1",
    });

    expect(mockedSetVisibility).toHaveBeenCalledWith(
      expect.objectContaining({
        guildId: "guild-1",
        meetingId: "meeting-1",
        visibility: "server",
        forceRotate: true,
      }),
    );
  });

  test("requires manage channel permission for auto-record meetings", async () => {
    principal.mockResolvedValue(currentMember());
    mockedEnsureUserCanManageChannel.mockResolvedValue(false);
    mockedGetMeetingHistory.mockResolvedValue(
      buildMeeting({
        isAutoRecording: true,
        meetingCreatorId: "user-2",
      }),
    );

    await expect(
      buildCaller().meetingShares.setVisibility({
        serverId: "guild-1",
        meetingId: "meeting-1",
        visibility: "server",
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Manage channel permission required",
    });
  });

  test("allows auto-record meeting creator to share without manage channel", async () => {
    const user = getMockUser();
    principal.mockResolvedValue(currentMember());
    mockedEnsureUserCanManageChannel.mockResolvedValue(false);
    mockedGetMeetingHistory.mockResolvedValue(
      buildMeeting({
        isAutoRecording: true,
        meetingCreatorId: user.id,
      }),
    );

    await expect(
      buildCaller(user).meetingShares.setVisibility({
        serverId: "guild-1",
        meetingId: "meeting-1",
        visibility: "server",
      }),
    ).resolves.toBeDefined();
    expect(mockedSetVisibility).toHaveBeenCalled();
  });

  test("requires share permission before returning share state", async () => {
    principal.mockResolvedValue(currentMember());
    mockedGetMeetingHistory.mockResolvedValue(
      buildMeeting({
        meetingCreatorId: "someone-else",
        isAutoRecording: false,
      }),
    );

    await expect(
      buildCaller().meetingShares.getShareState({
        serverId: "guild-1",
        meetingId: "meeting-1",
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Only the meeting starter can share this meeting",
    });
    expect(mockedGetShareState).not.toHaveBeenCalled();
  });

  test("public endpoint returns not found for non-public share records", async () => {
    mockedGetShareById.mockResolvedValue({
      pk: "GUILD#guild-1",
      sk: "SHARE#share-1",
      type: "meetingShare",
      guildId: "guild-1",
      meetingId: "meeting-1",
      shareId: "share-1",
      visibility: "server",
      sharedAt: "2025-01-01T00:00:00.000Z",
      sharedByUserId: "user-1",
    });

    await expect(
      buildCaller().meetingShares.getPublicMeeting({
        serverId: "guild-1",
        shareId: "share-1",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("shared endpoint returns not found for public share when policy is server", async () => {
    mockedGetSnapshotEnum.mockReturnValue("server");
    mockedGetShareById.mockResolvedValue({
      pk: "GUILD#guild-1",
      sk: "SHARE#share-1",
      type: "meetingShare",
      guildId: "guild-1",
      meetingId: "meeting-1",
      shareId: "share-1",
      visibility: "public",
      sharedAt: "2025-01-01T00:00:00.000Z",
      sharedByUserId: "user-1",
    });

    await expect(
      buildCaller().meetingShares.getSharedMeeting({
        serverId: "guild-1",
        shareId: "share-1",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  test.each(["getSharedMeeting", "getPublicMeeting"] as const)(
    "%s rejects restricted meetings and revoked legacy links",
    async (procedure) => {
      const input = { serverId: "guild-1", shareId: "share-1" };
      mockedGetMeetingHistory.mockResolvedValue(
        buildMeeting({ restrictedUserIds: [], accessVersion: 1 }),
      );
      await expect(
        buildCaller().meetingShares[procedure](input),
      ).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      mockedGetMeetingHistory.mockResolvedValue(
        buildMeeting({ accessVersion: 2 }),
      );
      await expect(
        buildCaller().meetingShares[procedure](input),
      ).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(mockedBuildSharedPayload).not.toHaveBeenCalled();
    },
  );

  test("an archived meeting is not served through its share link", async () => {
    mockedGetMeetingHistory.mockResolvedValue(
      buildMeeting({ archivedAt: "2026-01-02T00:00:00.000Z" }),
    );
    await expect(
      buildCaller().meetingShares.getSharedMeeting({
        serverId: "guild-1",
        shareId: "share-1",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mockedBuildSharedPayload).not.toHaveBeenCalled();
  });

  test("archiving while the shared payload loads withholds it", async () => {
    mockedBuildSharedPayload.mockImplementationOnce(async () => {
      mockedGetMeetingHistory.mockResolvedValue(
        buildMeeting({ archivedAt: "2026-01-02T00:00:00.000Z" }),
      );
      return sharedPayload;
    });
    await expect(
      buildCaller().meetingShares.getSharedMeeting({
        serverId: "guild-1",
        shareId: "share-1",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("rejects a restriction applied while the shared payload is loading", async () => {
    mockedBuildSharedPayload.mockImplementationOnce(async () => {
      mockedGetMeetingHistory.mockResolvedValue(
        buildMeeting({ restrictedUserIds: [], accessVersion: 1 }),
      );
      return sharedPayload;
    });
    await expect(
      buildCaller().meetingShares.getSharedMeeting({
        serverId: "guild-1",
        shareId: "share-1",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("does not publish or rotate a link for a restricted meeting", async () => {
    mockedGetMeetingHistory.mockResolvedValue(
      buildMeeting({ restrictedUserIds: [] }),
    );
    const input = { serverId: "guild-1", meetingId: "meeting-1" };
    await expect(
      buildCaller().meetingShares.setVisibility({
        ...input,
        visibility: "server",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      buildCaller().meetingShares.rotate(input),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(mockedSetVisibility).not.toHaveBeenCalled();
  });

  test("public links cannot bypass membership even under a legacy public policy", async () => {
    const input = { serverId: "guild-1", shareId: "share-1" };
    await expect(
      buildCaller().meetingShares.getPublicMeeting(input),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mockedGetShareById).not.toHaveBeenCalled();
    expect(mockedBuildSharedPayload).not.toHaveBeenCalled();
  });
  test("a manager can revoke without opening the meeting, but cannot issue or rotate a link", async () => {
    const input = { serverId: "guild-1", meetingId: "meeting-1" };
    const caller = buildCaller().meetingShares;
    read.mockResolvedValue({ allowed: false, missing: [] });
    await expect(
      caller.setVisibility({ ...input, visibility: "server" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.rotate(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(caller.getShareState(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mockedSetVisibility).not.toHaveBeenCalled();
    await caller.setVisibility({ ...input, visibility: "private" });
    expect(mockedSetVisibility).toHaveBeenCalledWith(
      expect.objectContaining({ visibility: "private" }),
    );
  });
  test.each(["transcript", "timeline", "none"])(
    "records transcript delivery separately from a share open for %s",
    async (kind) => {
      const transcript = kind === "transcript" ? "fixture text" : "";
      const events: SharedMeetingPayload["meeting"]["events"] =
        kind === "timeline"
          ? [
              {
                id: "event",
                type: "voice",
                time: "00:00",
                text: "fixture event",
              },
            ]
          : [];
      mockedBuildSharedPayload.mockResolvedValue({
        meeting: { ...sharedPayload.meeting, transcript, events },
      });
      await buildCaller().meetingShares.getSharedMeeting({
        serverId: "guild-1",
        shareId: "share-1",
      });
      const calls = jest
        .mocked(auditMeetingAccess)
        .mock.calls.map(([event]) => event.action);
      expect(calls).toEqual(
        kind === "none" ? ["share_open"] : ["share_open", "share_transcript"],
      );
      expect(
        JSON.stringify(jest.mocked(auditMeetingAccess).mock.calls),
      ).not.toMatch(/fixture|share-1/);
    },
  );
  test("a mid-read transcript opt-out removes the shared transcript and timeline before delivery", async () => {
    jest.mocked(resolveMeetingArtifactAccess).mockResolvedValue({
      transcriptAccessEnabled: false,
      audioAccessEnabled: false,
    });
    const payload = await buildCaller().meetingShares.getSharedMeeting({
      serverId: "guild-1",
      shareId: "share-1",
    });
    expect(payload.meeting).toMatchObject({
      transcript: "",
      events: [],
      transcriptAccessEnabled: false,
    });
    expect(
      jest.mocked(auditMeetingAccess).mock.calls.map(([event]) => event.action),
    ).toEqual(["share_open"]);
  });
  test("rechecks the share after loading so rotation interrupts a pending response", async () => {
    mockedBuildSharedPayload.mockImplementationOnce(async () => {
      mockedGetShareById.mockResolvedValue(undefined);
      return sharedPayload;
    });
    await expect(
      buildCaller().meetingShares.getSharedMeeting({
        serverId: "guild-1",
        shareId: "share-1",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mockedBuildSharedPayload).toHaveBeenCalledTimes(1);
  });
  test("only the ordinary browsing rules can read a signed-in share", async () => {
    read.mockResolvedValue({ allowed: false, missing: [] });
    await expect(
      buildCaller().meetingShares.getSharedMeeting({
        serverId: "guild-1",
        shareId: "share-1",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "browse" }),
    );
    expect(mockedBuildSharedPayload).not.toHaveBeenCalled();
  });
});
