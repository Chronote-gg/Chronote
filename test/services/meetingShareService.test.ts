import {
  getMeetingShareRecordByShareIdService,
  getMeetingShareStateForMeetingService,
  setMeetingShareVisibilityService,
} from "../../src/services/meetingShareService";
import { getMockStore, resetMockStore } from "../../src/repositories/mockStore";
import { firstMockMeeting } from "../fixtures/mockStoreMeeting";

function shareDetails() {
  const { guildId, meeting, userId } = firstMockMeeting();
  return {
    guildId,
    meetingId: meeting.channelId_timestamp,
    sharedByUserId: userId,
    sharedByTag: "MockUser#0001",
  };
}

describe("meetingShareService", () => {
  beforeEach(() => {
    resetMockStore();
  });

  it("returns private when meeting is not shared", async () => {
    const { guildId, meeting } = firstMockMeeting();

    const state = await getMeetingShareStateForMeetingService({
      guildId,
      meetingId: meeting.channelId_timestamp,
    });

    expect(state.visibility).toBe("private");
    expect(state.shareId).toBeUndefined();
  });

  it("creates a server share and reuses shareId for same visibility", async () => {
    const share = shareDetails();

    const first = await setMeetingShareVisibilityService({
      ...share,
      visibility: "server",
    });
    expect(first.visibility).toBe("server");
    expect(first.shareId).toBeTruthy();
    expect(first.rotated).toBe(false);

    const second = await setMeetingShareVisibilityService({
      ...share,
      visibility: "server",
    });
    expect(second.visibility).toBe("server");
    expect(second.shareId).toBe(first.shareId);
    expect(second.rotated).toBe(false);
  });

  it("reissues a revoked share after restore without letting stale saves replace it", async () => {
    const { guildId, meeting, userId } = firstMockMeeting();
    const input = {
      guildId,
      meetingId: meeting.channelId_timestamp,
      visibility: "server" as const,
      sharedByUserId: userId,
    };
    const legacy = await setMeetingShareVisibilityService(input);
    expect(legacy.shareId).toBeDefined();
    const restored = { ...input, accessVersion: 2 };
    await expect(
      getMeetingShareStateForMeetingService(restored),
    ).resolves.toMatchObject({
      visibility: "private",
    });
    const reissued = await setMeetingShareVisibilityService(restored);
    expect(reissued.shareId).not.toBe(legacy.shareId);
    await expect(setMeetingShareVisibilityService(input)).rejects.toMatchObject(
      {
        code: "CONFLICT",
      },
    );
    await expect(
      getMeetingShareRecordByShareIdService({
        guildId,
        shareId: legacy.shareId!,
      }),
    ).resolves.toBeUndefined();
    await expect(
      getMeetingShareStateForMeetingService(restored),
    ).resolves.toMatchObject({
      shareId: reissued.shareId,
    });
  });

  it("rotates shareId when forceRotate is true", async () => {
    const share = shareDetails();

    const first = await setMeetingShareVisibilityService({
      ...share,
      visibility: "server",
    });

    const rotated = await setMeetingShareVisibilityService({
      ...share,
      visibility: "server",
      forceRotate: true,
    });

    expect(rotated.visibility).toBe("server");
    expect(rotated.shareId).toBeTruthy();
    expect(rotated.shareId).not.toBe(first.shareId);
    expect(rotated.rotated).toBe(true);

    const old = await getMeetingShareRecordByShareIdService({
      guildId: share.guildId,
      shareId: first.shareId ?? "",
    });
    expect(old).toBeUndefined();
  });

  it("rejects public issuance and replaces an old public share with a different signed-in link", async () => {
    const share = shareDetails();
    await expect(
      setMeetingShareVisibilityService({ ...share, visibility: "public" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const publicShare = await setMeetingShareVisibilityService({
      ...share,
      visibility: "server",
    });
    const store = getMockStore();
    for (const record of store.meetingSharesByShareKey.values())
      record.visibility = "public";
    for (const record of store.meetingSharesByMeetingKey.values())
      record.visibility = "public";
    await expect(
      getMeetingShareRecordByShareIdService({
        guildId: share.guildId,
        shareId: publicShare.shareId!,
      }),
    ).resolves.toBeUndefined();
    const serverShare = await setMeetingShareVisibilityService({
      ...share,
      visibility: "server",
    });
    expect(serverShare.visibility).toBe("server");
    expect(serverShare.rotated).toBe(true);
    expect(serverShare.shareId).toBeTruthy();
    expect(serverShare.shareId).not.toBe(publicShare.shareId);

    const previous = await getMeetingShareRecordByShareIdService({
      guildId: share.guildId,
      shareId: publicShare.shareId ?? "",
    });
    expect(previous).toBeUndefined();
  });

  it("turns off sharing and deletes share records", async () => {
    const share = shareDetails();

    const shared = await setMeetingShareVisibilityService({
      ...share,
      visibility: "server",
    });
    expect(shared.shareId).toBeTruthy();

    const off = await setMeetingShareVisibilityService({
      ...share,
      visibility: "private",
    });
    expect(off.visibility).toBe("private");
    expect(off.shareId).toBeUndefined();

    const check = await getMeetingShareRecordByShareIdService({
      guildId: share.guildId,
      shareId: shared.shareId ?? "",
    });
    expect(check).toBeUndefined();
  });
});
