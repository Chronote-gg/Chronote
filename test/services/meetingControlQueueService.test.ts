/** @jest-environment node */
import {
  enqueueMeetingControlCommand,
  getMeetingControlCommandForUser,
  waitForMeetingControlCommand,
} from "../../src/services/meetingControlQueueService";
import { PermissionFlagsBits } from "discord.js";
import { readGuildPrincipal } from "../../src/services/guildHistoryAuthorityService";
import { readServerAccessPolicy } from "../../src/services/serverAccessPolicy";
import { listGuildChannels } from "../../src/services/discordService";
import { resolveServerMeetingArtifactAccess } from "../../src/services/meetingArtifactAccessService";
import {
  channelPolicy,
  currentMember,
} from "../../src/testSupport/meetingReader";
import { MEETING_STATUS } from "../../src/types/meetingLifecycle";
import { getMockStore } from "../../src/repositories/mockStore";
import {
  getMeetingControlCommandRepository,
  resetMeetingControlCommandMemoryRepository,
} from "../../src/repositories/meetingControlCommandRepository";
jest.mock("../../src/services/guildHistoryAuthorityService", () => ({
  readGuildPrincipal: jest.fn(),
}));
jest.mock("../../src/services/serverAccessPolicy", () => ({
  ...jest.requireActual("../../src/services/serverAccessPolicy"),
  readServerAccessPolicy: jest.fn(),
}));
jest.mock("../../src/services/discordService", () => ({
  ...jest.requireActual("../../src/services/discordService"),
  listGuildChannels: jest.fn(),
}));
jest.mock("../../src/services/meetingArtifactAccessService", () => ({
  resolveServerMeetingArtifactAccess: jest.fn(),
}));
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

describe("live result delivery", () => {
  const guildId = "queue-replay-guild";
  const meetingId = "meeting";
  const userId = "actor";
  const requestId = "completed-live";
  const createdAt = new Date().toISOString();
  const expiresAt = Math.floor(Date.now() / 1000) + 600;
  const lease = {
    guildId,
    meetingId,
    ownerInstanceId: "owner",
    voiceChannelId: "voice",
    textChannelId: "text",
    isAutoRecording: false,
    status: MEETING_STATUS.IN_PROGRESS,
    createdAt,
    updatedAt: createdAt,
    leaseExpiresAt: expiresAt,
    expiresAt,
  };
  const channels = [
    { id: "voice", name: "Voice", type: 2 },
    { id: "text", name: "Notes", type: 0 },
  ];
  const permissions =
    PermissionFlagsBits.ViewChannel |
    PermissionFlagsBits.Connect |
    PermissionFlagsBits.ReadMessageHistory;
  const permit = (bits = permissions) =>
    jest.mocked(readGuildPrincipal).mockResolvedValue({
      ...currentMember(),
      roles: [{ id: guildId, permissions: String(bits) }],
    });
  beforeEach(() => {
    getMockStore().activeMeetingLeases.set(guildId, lease);
    permit();
    jest.mocked(readServerAccessPolicy).mockResolvedValue(channelPolicy);
    jest.mocked(listGuildChannels).mockResolvedValue(channels);
    jest.mocked(resolveServerMeetingArtifactAccess).mockResolvedValue({
      transcriptAccessEnabled: true,
      audioAccessEnabled: false,
    });
  });
  afterEach(() => {
    getMockStore().activeMeetingLeases.delete(guildId);
  });
  async function storeResult(
    commandType: "get_live_meeting_transcript" | "get_live_meeting_status",
  ) {
    const base = { serverId: guildId, meetingId };
    await getMeetingControlCommandRepository().writeCommand({
      requestId,
      commandType,
      userId,
      input: base,
      createdAt,
      updatedAt: createdAt,
      expiresAt,
      queueStatus: "completed",
      result:
        commandType === "get_live_meeting_transcript"
          ? { ...base, events: [], hasMore: false }
          : {
              ...base,
              status: lease.status,
              voiceChannelId: "voice",
              textChannelId: "text",
            },
    });
  }
  const read = () =>
    Promise.all([
      waitForMeetingControlCommand(requestId),
      getMeetingControlCommandForUser(requestId, userId),
    ]);
  async function expectHidden() {
    for (const snapshot of await read())
      expect(snapshot).toMatchObject({
        queueStatus: "failed",
        result: undefined,
      });
  }
  async function expectAvailable() {
    for (const snapshot of await read())
      expect(snapshot).toMatchObject({
        queueStatus: "completed",
        result: { serverId: guildId, meetingId },
      });
  }
  test("both queue read paths deny live transcript replay after the exact active meeting ends", async () => {
    await storeResult("get_live_meeting_transcript");
    await expectAvailable();
    const leases = getMockStore().activeMeetingLeases;
    leases.set(guildId, { ...lease, status: MEETING_STATUS.PROCESSING });
    await expectHidden();
    leases.set(guildId, { ...lease, meetingId: "new-meeting" });
    await expectHidden();
  });
  test("transcript opt-out blocks a completed response before delivery or polling", async () => {
    await storeResult("get_live_meeting_transcript");
    await expectAvailable();
    jest.mocked(resolveServerMeetingArtifactAccess).mockResolvedValue({
      transcriptAccessEnabled: false,
      audioAccessEnabled: false,
    });
    await expectHidden();
  });
  test.each([
    "get_live_meeting_status",
    "get_live_meeting_transcript",
  ] as const)(
    "both immediate and polled %s require current membership, portal and both channel permissions",
    async (commandType) => {
      await storeResult(commandType);
      await expectAvailable();
      await expect(
        getMeetingControlCommandForUser(requestId, "other"),
      ).resolves.toBeUndefined();
      jest.mocked(readGuildPrincipal).mockResolvedValue(false);
      await expectHidden();
      jest.mocked(readGuildPrincipal).mockResolvedValue(null);
      await expectHidden();
      permit();
      jest
        .mocked(readServerAccessPolicy)
        .mockResolvedValue({ ...channelPolicy, portal: { mode: "admins" } });
      await expectHidden();
      jest.mocked(readServerAccessPolicy).mockResolvedValue(channelPolicy);
      permit(permissions & ~PermissionFlagsBits.Connect);
      await expectHidden();
      permit(permissions & ~PermissionFlagsBits.ReadMessageHistory);
      await expectHidden();
      permit();
      await expectAvailable();
      jest.mocked(listGuildChannels).mockResolvedValue([]);
      await expectHidden();
    },
  );
});
