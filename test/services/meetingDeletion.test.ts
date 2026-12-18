/** @jest-environment node */
import { config } from "../../src/services/configService";
import { getMockStore, resetMockStore } from "../../src/repositories/mockStore";
import { getMeetingHistoryRepository } from "../../src/repositories/meetingHistoryRepository";
import { getMeetingUpdateDeliveryRepository } from "../../src/db";
import {
  currentMeetingDeletionRefusal,
  deleteMeetingPermanently,
} from "../../src/services/meetingDeletionService";
import { getRollingUsageForGuild } from "../../src/services/meetingUsageService";
import { createMeeting } from "../../src/testSupport/mcpMeetingFixture";
import { MEETING_STATUS } from "../../src/types/meetingLifecycle";
import {
  type DeletedStubPins,
  deletedStubPins,
} from "../../src/utils/meetingDeletion";

const GUILD = "guild-delete-test";
const AT = new Date("2026-01-03T00:00:00.000Z");
const folder = (meetingId: string) =>
  `${GUILD}/channel-1_${meetingId}_2026-01-02T00-00-00.000Z/`;
const meeting = (meetingId: string, duration: number) =>
  createMeeting(meetingId, {
    guildId: GUILD,
    channelId_timestamp: `channel-1#2026-01-02T00:00:00.000Z-${meetingId}`,
    timestamp: "2026-01-02T00:00:00.000Z",
    status: MEETING_STATUS.COMPLETE,
    duration,
    notes: "Notes for the meeting",
    audioS3Key: `${folder(meetingId)}audio_combined.mp3`,
    processing: { transcription: "ready" },
  });

let previousMock: boolean;
beforeEach(() => {
  previousMock = config.mock.enabled;
  config.mock.enabled = true;
  resetMockStore();
  getMockStore().meetingHistoryByGuild.set(GUILD, [
    meeting("m1", 600),
    meeting("m10", 300),
  ]);
  const objects = getMockStore().objectsByKey;
  objects.set(`${folder("m1")}audio_combined.mp3`, "audio");
  objects.set(`${folder("m1")}checkpoints/v1/1-a/segment.ogg`, "audio");
  objects.set(`${folder("m10")}audio_combined.mp3`, "sibling audio");
});
afterEach(() => {
  config.mock.enabled = previousMock;
});

const remove = () =>
  deleteMeetingPermanently({
    guildId: GUILD,
    channelIdTimestamp: meeting("m1", 0).channelId_timestamp,
    userId: "deleter-1",
  });

test("a deleted meeting is hidden from every read but still counts toward usage", async () => {
  const before = await getRollingUsageForGuild(GUILD, AT);
  expect(before.usedSeconds).toBe(900);

  await remove();

  const repository = getMeetingHistoryRepository();
  const key = meeting("m1", 0).channelId_timestamp;
  await expect(repository.get(GUILD, key)).resolves.toBeUndefined();
  await expect(
    getMeetingUpdateDeliveryRepository().getStrong({
      guildId: GUILD,
      channelId_timestamp: key,
    }),
  ).resolves.toBeUndefined();
  const listed = await repository.listRecentByGuild(GUILD, 10, {
    includeArchived: true,
  });
  expect(listed.map((row) => row.meetingId)).toEqual(["m10"]);
  const ranged = await repository.listByGuildTimestampRange(
    GUILD,
    "2026-01-01T00:00:00.000Z",
    "2026-01-04T00:00:00.000Z",
  );
  expect(ranged.map((row) => row.meetingId)).toEqual(["m10"]);
  const page = await repository.listByGuildTimestampPage(GUILD, {
    startTimestamp: "2026-01-01T00:00:00.000Z",
    endTimestamp: "2026-01-04T00:00:00.000Z",
    limit: 10,
  });
  expect(page.items.map((item) => item.record.meetingId)).toEqual(["m10"]);

  const after = await getRollingUsageForGuild(GUILD, AT);
  expect(after.usedSeconds).toBe(before.usedSeconds);

  const stored = await repository.getIncludingDeleted(GUILD, key);
  expect(stored).toMatchObject({ deletedByUserId: "deleter-1", duration: 600 });
  expect(stored?.notes).toBeUndefined();
});

test("delete removes only this meeting's objects and is a no-op once done", async () => {
  await remove();
  const keys = [...getMockStore().objectsByKey.keys()];
  expect(keys.filter((key) => key.startsWith(folder("m1")))).toEqual([]);
  expect(keys).toContain(`${folder("m10")}audio_combined.mp3`);
  await expect(remove()).resolves.toBeUndefined();
});

test("writes through the repository cannot touch a deleted stub", async () => {
  await remove();
  const repository = getMeetingHistoryRepository();
  const key = meeting("m1", 0).channelId_timestamp;
  await expect(
    repository.updateArchive({
      guildId: GUILD,
      channelId_timestamp: key,
      archived: true,
      archivedByUserId: "user-1",
    }),
  ).resolves.toBe(false);
  await expect(repository.updateTags(GUILD, key, ["tag"], 0)).resolves.toBe(
    false,
  );
  await expect(
    repository.updateAccessGrants({
      guildId: GUILD,
      channelId_timestamp: key,
      accessGrants: [],
    }),
  ).resolves.toBe(false);
});

test.each([
  { name: "delivery revision", moved: { deliveryRevision: "seen-earlier" } },
  {
    name: "processing retry",
    moved: { processingRetry: { jobId: "job-1" } },
  },
  { name: "recording render", moved: { recordingJob: { id: "render-1" } } },
])(
  "the stub write fails when the $name moved after the read",
  async ({ moved }) => {
    const repository = getMeetingHistoryRepository();
    const key = meeting("m1", 0).channelId_timestamp;
    const row = await repository.getIncludingDeleted(GUILD, key);
    const stub = { ...row!, deletedAt: "2026-01-03T00:00:00.000Z" };
    const observed = deletedStubPins(row!);
    await expect(
      repository.replaceWithDeletedStub(stub, {
        ...observed,
        ...moved,
      } as DeletedStubPins),
    ).resolves.toBe(false);
    await expect(
      repository.replaceWithDeletedStub(stub, observed),
    ).resolves.toBe(true);
  },
);

test.each([
  { name: "a server meeting", personal: false, refused: null },
  {
    name: "a personal upload queued a minute ago",
    personal: true,
    refused: expect.stringContaining("finished moments ago"),
  },
])("detail refusal for $name", async ({ personal, refused }) => {
  const now = new Date().toISOString();
  if (personal)
    getMockStore().personalMediaUploadsById.set("upload-1", {
      uploadId: "upload-1",
      ownerUserId: "user-1",
      status: "complete",
      mediaKind: "audio",
      sourceS3Key: "personal-media-uploads/user-1/upload-1/source.mp3",
      contentType: "audio/mpeg",
      fileSize: 1,
      createdAt: now,
      updatedAt: now,
      queuedAt: new Date(Date.now() - 60_000).toISOString(),
    });
  const row = personal
    ? createMeeting("upload-1", {
        guildId: "personal:user-1",
        ownershipScope: "personal",
        ownerUserId: "user-1",
        status: MEETING_STATUS.COMPLETE,
      })
    : meeting("m1", 60);
  await expect(currentMeetingDeletionRefusal(row)).resolves.toEqual(refused);
});
