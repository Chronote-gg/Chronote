/** @jest-environment node */
import {
  enqueueMeetingControlCommand,
  getMeetingControlCommandForUser,
  waitForMeetingControlCommand,
} from "../../src/services/meetingControlQueueService";
import { MEETING_STATUS } from "../../src/types/meetingLifecycle";
import { getMockStore } from "../../src/repositories/mockStore";
import {
  getMeetingControlCommandRepository,
  resetMeetingControlCommandMemoryRepository,
} from "../../src/repositories/meetingControlCommandRepository";
const untrusted = {
  requestId: "fixture:11111111-1111-4111-8111-111111111111",
  commandType: "start_meeting" as const,
  userId: "actor",
  input: { serverId: "guild", fixture: true, grantId: "copied" },
};
beforeEach(() => {
  resetMeetingControlCommandMemoryRepository();
  getMockStore().deploymentControlRecords.clear();
});
test("public enqueue assigns its own ordinary request identity", async () => {
  const command = await enqueueMeetingControlCommand(untrusted);
  expect(command.requestId).not.toBe(untrusted.requestId);
  expect(command.requestId).not.toMatch(/^fixture:/);
});
test("a command is enqueued with no deployment control record present", async () => {
  const command = await enqueueMeetingControlCommand(untrusted);
  await expect(
    getMeetingControlCommandRepository().getCommand(command.requestId),
  ).resolves.toMatchObject({
    queueStatus: "pending",
    commandType: "start_meeting",
  });
});
test("owner control enqueue keeps its target owner", async () => {
  await expect(
    enqueueMeetingControlCommand({
      commandType: "stop_meeting",
      userId: "actor",
      input: { serverId: "guild", meetingId: "meeting" },
      targetOwnerInstanceId: "owner",
    }),
  ).resolves.toMatchObject({
    commandType: "stop_meeting",
    targetOwnerInstanceId: "owner",
  });
});

test("both queue read paths deny live transcript replay after the exact active meeting ends", async () => {
  const guildId = "queue-replay-guild";
  const meetingId = "meeting";
  const userId = "actor";
  const repo = getMeetingControlCommandRepository();
  const requestId = "completed-transcript";
  const now = new Date();
  const expiresAt = Math.floor(now.getTime() / 1000) + 60;
  await repo.writeCommand({
    requestId,
    commandType: "get_live_meeting_transcript",
    userId,
    input: { serverId: guildId, meetingId },
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    expiresAt,
    queueStatus: "completed",
    result: {
      serverId: guildId,
      meetingId,
      events: [],
      hasMore: false,
    },
  });
  const leases = getMockStore().activeMeetingLeases;
  const lease = {
    guildId,
    meetingId,
    ownerInstanceId: "owner",
    voiceChannelId: "voice",
    textChannelId: "text",
    isAutoRecording: false,
    status: MEETING_STATUS.IN_PROGRESS,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    leaseExpiresAt: expiresAt,
    expiresAt,
  };
  leases.set(guildId, lease);
  const read = () =>
    Promise.all([
      waitForMeetingControlCommand(requestId),
      getMeetingControlCommandForUser(requestId, userId),
    ]);
  try {
    expect(await read()).toEqual(
      Array(2).fill(
        expect.objectContaining({
          queueStatus: "completed",
          result: expect.any(Object),
        }),
      ),
    );
    leases.set(guildId, { ...lease, status: MEETING_STATUS.PROCESSING });
    for (const snapshot of await read()) {
      expect(snapshot).toMatchObject({
        queueStatus: "failed",
        result: undefined,
      });
    }
    leases.set(guildId, { ...lease, meetingId: "new-meeting" });
    for (const snapshot of await read()) {
      expect(snapshot).toMatchObject({
        queueStatus: "failed",
        result: undefined,
      });
    }
  } finally {
    leases.delete(guildId);
  }
});
