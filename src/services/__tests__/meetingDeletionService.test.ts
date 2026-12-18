/** @jest-environment node */
import { createMeeting } from "../../testSupport/mcpMeetingFixture";
import type { MeetingHistory } from "../../types/db";
import { MEETING_STATUS } from "../../types/meetingLifecycle";
import {
  buildDeletedMeetingStub,
  deleteMeetingPermanently,
  meetingArtifactPrefixes,
  meetingDiscordMessages,
  MeetingDeletionRefused,
  MeetingNotFoundForDeletion,
  type MeetingDeletionDeps,
} from "../meetingDeletionService";

const NOW = "2026-02-01T00:00:00.000Z";
const FOLDER = "guild-1/channel-1_m1_2026-01-01T00-00-00.000Z/";

const guildRow = (overrides: Partial<MeetingHistory> = {}) =>
  createMeeting("m1", {
    channelId_timestamp: "channel-1#2026-01-01T00:00:00.000Z",
    status: MEETING_STATUS.COMPLETE,
    textChannelId: "text-1",
    notesChannelId: "notes-1",
    startMessageId: "start-1",
    summaryMessageId: "summary-1",
    notesMessageIds: ["notes-a", "notes-b"],
    audioS3Key: `${FOLDER}audio_combined.mp3`,
    transcriptS3Key: `${FOLDER}transcript.json`,
    chatS3Key: `${FOLDER}chat.json`,
    participants: [{ id: "111111111111111111", username: "User A" }],
    ...overrides,
  });

const personalRow = (overrides: Partial<MeetingHistory> = {}) =>
  createMeeting("upload-1", {
    guildId: "personal:user-1",
    channelId: "personal",
    channelId_timestamp: "personal#2026-01-01T00:00:00.000Z",
    ownershipScope: "personal",
    ownerUserId: "user-1",
    status: MEETING_STATUS.COMPLETE,
    audioS3Key: "personal/user-1/upload-1/attempt-1/audio.mp3",
    transcriptS3Key: "personal/user-1/upload-1/attempt-1/transcript.json",
    ...overrides,
  });

function harness(initial: MeetingHistory) {
  let row: MeetingHistory | undefined = structuredClone(initial);
  const calls: string[] = [];
  const failOnce = new Set<string>();
  const step = (name: string) => async (): Promise<void> => {
    calls.push(name);
    if (failOnce.delete(name)) throw new Error(`${name} failed`);
  };
  const deps: MeetingDeletionDeps = {
    rows: {
      getIncludingDeleted: jest.fn(async () => row && structuredClone(row)),
      replaceWithDeletedStub: jest.fn(async (stub: MeetingHistory) => {
        calls.push("stub");
        if (failOnce.delete("stub")) throw new Error("stub failed");
        row = stub;
        return true;
      }),
    },
    deleteS3Prefix: jest.fn(step("s3")),
    personalUploads: { deleteWithSegments: jest.fn(step("personalUploads")) },
    userIndex: { delete: jest.fn(step("userIndex")) },
    shares: {
      getByMeetingId: jest.fn(async () => ({
        pk: "pk",
        sk: "sk",
        type: "meetingShareByMeeting" as const,
        guildId: initial.guildId,
        meetingId: initial.channelId_timestamp,
        shareId: "share-1",
        visibility: "server" as const,
        updatedAt: NOW,
      })),
      delete: jest.fn(async () => {
        await step("shares")();
        return true;
      }),
    },
    feedback: { deleteTarget: jest.fn(step("feedback")) },
    notion: {
      deleteAutomationMeetingExport: jest.fn(step("notion")),
      deleteMeetingExport: jest.fn(step("notion")),
    },
    deleteDiscordMessage: jest.fn(async () => {
      await step("discord")();
      return true;
    }),
    now: () => NOW,
  };
  return {
    deps,
    calls,
    failOnce,
    current: () => row,
    setRow: (next: MeetingHistory | undefined) => {
      row = next;
    },
  };
}

const input = (row: MeetingHistory) => ({
  guildId: row.guildId,
  channelIdTimestamp: row.channelId_timestamp,
  userId: "deleter-1",
});

describe("deleteMeetingPermanently", () => {
  test("runs S3, satellite rows and Discord before the final stub write", async () => {
    const h = harness(guildRow());
    await deleteMeetingPermanently(input(guildRow()), h.deps);
    const order = [...new Set(h.calls)];
    expect(order).toEqual([
      "s3",
      "userIndex",
      "shares",
      "feedback",
      "notion",
      "discord",
      "stub",
    ]);
    expect(h.deps.deleteS3Prefix).toHaveBeenCalledWith(FOLDER);
    expect(h.deps.userIndex.delete).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ userId: "111111111111111111" }),
      ]),
    );
    expect(h.deps.feedback.deleteTarget).toHaveBeenCalledWith(
      "TARGET#meeting_summary#channel-1#2026-01-01T00:00:00.000Z",
      "guild-1",
    );
    expect(h.deps.notion.deleteMeetingExport).toHaveBeenCalledWith({
      userId: "deleter-1",
      guildId: "guild-1",
      meetingId: "channel-1#2026-01-01T00:00:00.000Z",
    });
    expect(h.current()).toMatchObject({
      deletedAt: NOW,
      deletedByUserId: "deleter-1",
    });
  });

  test("deletes the personal upload prefixes and its job rows", async () => {
    const row = personalRow();
    const h = harness(row);
    await deleteMeetingPermanently(input(row), h.deps);
    expect(h.deps.deleteS3Prefix).toHaveBeenNthCalledWith(
      1,
      "personal/user-1/upload-1/",
    );
    expect(h.deps.deleteS3Prefix).toHaveBeenNthCalledWith(
      2,
      "personal-media-uploads/user-1/upload-1/",
    );
    expect(h.deps.personalUploads.deleteWithSegments).toHaveBeenCalledWith(
      "upload-1",
    );
    expect(h.calls.indexOf("personalUploads")).toBeLessThan(
      h.calls.indexOf("stub"),
    );
  });

  test.each(["s3", "userIndex", "shares", "feedback", "notion", "stub"])(
    "a failure at %s leaves the meeting visible and a second run completes",
    async (failing) => {
      const row = guildRow();
      const h = harness(row);
      h.failOnce.add(failing);
      await expect(
        deleteMeetingPermanently(input(row), h.deps),
      ).rejects.toThrow(`${failing} failed`);
      expect(h.current()?.deletedAt).toBeUndefined();
      expect(h.current()?.notes).toBe(row.notes);

      await deleteMeetingPermanently(input(row), h.deps);
      expect(h.current()?.deletedAt).toBe(NOW);
    },
  );

  test("a Discord failure is logged and does not fail the delete", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const row = guildRow();
    const h = harness(row);
    jest
      .mocked(h.deps.deleteDiscordMessage)
      .mockRejectedValue(new Error("Discord message delete failed (403)"));
    await deleteMeetingPermanently(input(row), h.deps);
    expect(h.deps.deleteDiscordMessage).toHaveBeenCalledTimes(4);
    expect(h.current()?.deletedAt).toBe(NOW);
    expect(warn).toHaveBeenCalledTimes(4);
    warn.mockRestore();
  });

  test.each([
    { status: MEETING_STATUS.STARTING },
    { status: MEETING_STATUS.IN_PROGRESS },
    { status: MEETING_STATUS.PROCESSING },
    {
      status: MEETING_STATUS.COMPLETE,
      finish: { attempts: 0, phase: "deliver" as const },
    },
    {
      status: MEETING_STATUS.COMPLETE,
      publicationRepair: {
        kind: "running",
      } as unknown as MeetingHistory["publicationRepair"],
    },
  ])("refuses while the meeting is busy: %o", async (busy) => {
    const row = guildRow(busy);
    const h = harness(row);
    await expect(deleteMeetingPermanently(input(row), h.deps)).rejects.toThrow(
      MeetingDeletionRefused,
    );
    expect(h.calls).toEqual([]);
  });

  test("a missing row is not found and an existing stub is already done", async () => {
    const h = harness(guildRow());
    h.setRow(undefined);
    await expect(
      deleteMeetingPermanently(input(guildRow()), h.deps),
    ).rejects.toThrow(MeetingNotFoundForDeletion);

    h.setRow(buildDeletedMeetingStub(guildRow(), "earlier", NOW));
    await deleteMeetingPermanently(input(guildRow()), h.deps);
    expect(h.calls).toEqual([]);
  });

  test("a stub write refused by the guard reports why, or succeeds if another delete won", async () => {
    const row = guildRow();
    const h = harness(row);
    jest
      .mocked(h.deps.rows.replaceWithDeletedStub)
      .mockImplementation(async () => {
        h.setRow({ ...row, status: MEETING_STATUS.PROCESSING });
        return false;
      });
    await expect(deleteMeetingPermanently(input(row), h.deps)).rejects.toThrow(
      "still being recorded or processed",
    );

    h.setRow(row);
    jest
      .mocked(h.deps.rows.replaceWithDeletedStub)
      .mockImplementation(async (stub) => {
        h.setRow(stub);
        return false;
      });
    await expect(
      deleteMeetingPermanently(input(row), h.deps),
    ).resolves.toBeUndefined();
  });
});

describe("meetingArtifactPrefixes", () => {
  test("returns the meeting folder and never a sibling sharing a leading substring", () => {
    const prefixes = meetingArtifactPrefixes(guildRow());
    expect(prefixes).toEqual([FOLDER]);
    const siblingKeys = [
      "guild-1/channel-1_m10_2026-01-01T00-00-00.000Z/audio_combined.mp3",
      "guild-1/channel-1_m1_2026-01-01T00-00-00.000Z0/transcript.json",
      "guild-10/channel-1_m1_2026-01-01T00-00-00.000Z/transcript.json",
    ];
    for (const prefix of prefixes) {
      expect(prefix.endsWith("/")).toBe(true);
      for (const key of siblingKeys) expect(key.startsWith(prefix)).toBe(false);
    }
  });

  test("includes the checkpoint folder and stored folders under an older root", () => {
    const checkpointFolder =
      "old-root/guild-1/channel-1_m1_2025-12-31T23-59-59.000Z/";
    const row = guildRow({
      checkpoint: {
        artifactFolder: checkpointFolder,
      } as unknown as MeetingHistory["checkpoint"],
      transcriptS3Key: `${checkpointFolder}transcript-retry-job-1.json`,
    });
    expect(meetingArtifactPrefixes(row)).toEqual([FOLDER, checkpointFolder]);
  });

  test.each([
    "guild-1/channel-1_m2_2026-01-01T00-00-00.000Z/audio_combined.mp3",
    "guild-2/channel-1_m1_2026-01-01T00-00-00.000Z/audio_combined.mp3",
    "guild-1/channel-1_m1_/audio.mp3",
  ])("refuses a stored key outside the meeting folder: %s", (audioS3Key) => {
    const row = guildRow({ audioS3Key });
    expect(() => meetingArtifactPrefixes(row)).toThrow("outside its folder");
  });

  test("personal prefixes are bounded by owner and upload", () => {
    expect(meetingArtifactPrefixes(personalRow())).toEqual([
      "personal/user-1/upload-1/",
      "personal-media-uploads/user-1/upload-1/",
    ]);
    expect(() =>
      meetingArtifactPrefixes(
        personalRow({ audioS3Key: "personal/user-1/upload-10/a.mp3" }),
      ),
    ).toThrow("outside its folder");
    expect(() =>
      meetingArtifactPrefixes(personalRow({ meetingId: "" })),
    ).toThrow("identity is invalid");
    expect(() =>
      meetingArtifactPrefixes(personalRow({ guildId: "personal:user-2" })),
    ).toThrow("identity is invalid");
  });

  test("ids containing a slash are refused", () => {
    expect(() =>
      meetingArtifactPrefixes(guildRow({ meetingId: "m1/../m2" })),
    ).toThrow("identity is invalid");
  });
});

describe("meetingDiscordMessages", () => {
  test("collects every posted message once, in the channel it lives in", () => {
    const row = guildRow({
      updateDelivery: {
        createdCandidates: [
          { channelId: "notes-1", messageId: "notes-a" },
          { channelId: "notes-1", messageId: "notes-c" },
        ],
        cleanupCandidates: [],
      } as unknown as MeetingHistory["updateDelivery"],
    });
    expect(meetingDiscordMessages(row)).toEqual([
      { channelId: "text-1", messageId: "start-1" },
      { channelId: "text-1", messageId: "summary-1" },
      { channelId: "notes-1", messageId: "notes-a" },
      { channelId: "notes-1", messageId: "notes-b" },
      { channelId: "notes-1", messageId: "notes-c" },
    ]);
  });
});

describe("buildDeletedMeetingStub", () => {
  test("a row loaded with every content field keeps none of it", () => {
    const secret = "SECRET-CONTENT";
    const row = guildRow({
      notes: secret,
      notesDelta: { ops: [{ insert: secret }] },
      notesHistory: [
        { version: 1, notes: secret, editedBy: "u", editedAt: NOW },
      ],
      suggestionsHistory: [{ userId: "u", text: secret, createdAt: NOW }],
      chapters: secret as unknown as MeetingHistory["chapters"],
      meetingName: secret,
      summarySentence: secret,
      summaryLabel: secret,
      context: secret,
      tags: [secret],
      attendees: [secret],
      accessGrants: [{ targetType: "user", userId: secret }],
      restrictedUserIds: [secret],
      additionalReaderIds: [secret],
      readerRoleIds: [secret],
      meetingCreatorId: secret,
      ownerUserId: secret,
      startTriggeredByUserId: secret,
      endTriggeredByUserId: secret,
      cancellationReason: secret,
      transcript: secret,
      archivedByUserId: secret,
      notesLastEditedBy: secret,
      updateDeliveryDueAt: 1,
      processingRetryDueAt: 1,
      operatorRecovery: secret,
      recoveryExport: secret as unknown as MeetingHistory["recoveryExport"],
      checkpoint: secret as unknown as MeetingHistory["checkpoint"],
      recovery: secret as unknown as MeetingHistory["recovery"],
      lifecycleVersion: 2,
      ownerInstanceId: secret,
      processing: { transcription: "ready", notes: "generated" },
      audioLoss: { daveUpperBoundMs: 10 },
      captureCoverage: { kind: "unknown" },
      capture: { kind: "unknown" },
      isAutoRecording: true,
      startReason: "manual_command",
    } as Partial<MeetingHistory>);
    const stub = buildDeletedMeetingStub(row, "deleter-1", NOW);
    expect(JSON.stringify(stub)).not.toContain(secret);
    for (const field of [
      "audioS3Key",
      "transcriptS3Key",
      "chatS3Key",
      "startMessageId",
      "summaryMessageId",
      "notesMessageIds",
      "textChannelId",
      "notesChannelId",
      "updateDeliveryDueAt",
      "processingRetryDueAt",
      "lifecycleVersion",
      "accessVersion",
    ])
      expect(stub).not.toHaveProperty(field);
    expect(stub).toMatchObject({
      guildId: "guild-1",
      channelId_timestamp: row.channelId_timestamp,
      meetingId: "m1",
      timestamp: row.timestamp,
      duration: row.duration,
      status: MEETING_STATUS.COMPLETE,
      participants: [],
      processing: { transcription: "ready", notes: "generated" },
      audioLoss: { daveUpperBoundMs: 10 },
      isAutoRecording: true,
      deletedAt: NOW,
      deletedByUserId: "deleter-1",
    });
  });
});
