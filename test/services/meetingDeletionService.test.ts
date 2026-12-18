/** @jest-environment node */
import { createMeeting } from "../../src/testSupport/mcpMeetingFixture";
import type { MeetingHistory } from "../../src/types/db";
import { MEETING_STATUS } from "../../src/types/meetingLifecycle";
import {
  buildDeletedMeetingStub,
  deleteMeetingPermanently,
  meetingArtifactPrefixes,
  meetingDiscordMessages,
  MeetingArtifactsUnmatched,
  MeetingDeletionRefused,
  MeetingDeletionTimedOut,
  MeetingDiscordUnreachable,
  MeetingNotFoundForDeletion,
  type MeetingDeletionDeps,
} from "../../src/services/meetingDeletionService";
import { meetingUpdateDeliverySchema } from "../../src/types/meetingUpdateDelivery";
import { DiscordMessageHttpError } from "../../src/services/discordMessageEditor";
import type { PersonalMediaUploadJobRecord } from "../../src/types/db";
import {
  attempt,
  pending,
  postOperation,
  running,
  verifiedState,
} from "../types/meetingUpdateDelivery.fixture";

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
    personalUploads: {
      get: jest.fn(async () => undefined),
      deleteWithSegments: jest.fn(step("personalUploads")),
    },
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
    now: () => new Date(NOW),
    deadlineMs: 10_000,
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
  test("runs S3, Discord, then the rows that list the meeting, then the stub", async () => {
    const h = harness(guildRow());
    await deleteMeetingPermanently(input(guildRow()), h.deps);
    const order = [...new Set(h.calls)];
    expect(order).toEqual([
      "s3",
      "discord",
      "shares",
      "feedback",
      "notion",
      "stub",
      "userIndex",
    ]);
    expect(h.deps.deleteS3Prefix).toHaveBeenCalledWith(
      FOLDER,
      expect.any(AbortSignal),
    );
    expect(h.deps.userIndex.delete).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ userId: "111111111111111111" }),
      ]),
    );
    expect(h.deps.feedback.deleteTarget).toHaveBeenCalledWith(
      "TARGET#meeting_summary#channel-1#2026-01-01T00:00:00.000Z",
      "guild-1",
      expect.any(AbortSignal),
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
      expect.any(AbortSignal),
    );
    expect(h.deps.deleteS3Prefix).toHaveBeenNthCalledWith(
      2,
      "personal-media-uploads/user-1/upload-1/",
      expect.any(AbortSignal),
    );
    expect(h.deps.personalUploads.deleteWithSegments).toHaveBeenCalledWith(
      "upload-1",
    );
    expect(h.calls.indexOf("personalUploads")).toBeLessThan(
      h.calls.indexOf("stub"),
    );
  });

  test("a user index failure after the stub still reports the meeting deleted", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const row = guildRow();
    const h = harness(row);
    h.failOnce.add("userIndex");
    await expect(
      deleteMeetingPermanently(input(row), h.deps),
    ).resolves.toBeUndefined();
    expect(h.current()?.deletedAt).toBe(NOW);
    expect(error).toHaveBeenCalledWith(
      "Meeting delete left user index pointers behind",
      expect.objectContaining({ guildId: "guild-1", meetingId: "m1" }),
    );
    error.mockRestore();
  });

  test.each(["s3", "shares", "feedback", "notion", "stub"])(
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

  // Each row: what the first call returns or throws, then every later call.
  test.each([
    {
      name: "404 already gone",
      first: false,
      later: false,
      failure: undefined,
      startCalls: 1,
    },
    {
      name: "401 bad bot token",
      first: new DiscordMessageHttpError("notes deletion", 401),
      later: true,
      failure: MeetingDiscordUnreachable,
      startCalls: 1,
    },
    {
      name: "403 missing access",
      first: new DiscordMessageHttpError("notes deletion", 403),
      later: new DiscordMessageHttpError("notes deletion", 403),
      failure: undefined,
      startCalls: 1,
    },
    {
      name: "429 then success",
      first: new DiscordMessageHttpError("notes deletion", 429, 0.001),
      later: true,
      failure: undefined,
      startCalls: 2,
    },
    {
      name: "429 on every attempt",
      first: new DiscordMessageHttpError("notes deletion", 429, 0.001),
      later: new DiscordMessageHttpError("notes deletion", 429, 0.001),
      failure: MeetingDeletionTimedOut,
      startCalls: 3,
    },
    {
      name: "500 on every attempt",
      first: new DiscordMessageHttpError("notes deletion", 500),
      later: new DiscordMessageHttpError("notes deletion", 500),
      failure: MeetingDeletionTimedOut,
      startCalls: 3,
    },
  ])("Discord $name", async ({ first, later, failure, startCalls }) => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const row = guildRow();
    const h = harness(row);
    const reply = (value: boolean | Error) =>
      value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
    jest
      .mocked(h.deps.deleteDiscordMessage)
      .mockImplementationOnce(() => reply(first))
      .mockImplementation(() => reply(later));
    const run = deleteMeetingPermanently(input(row), h.deps);
    const settled = run.then(
      () => "done",
      (error: unknown) => error,
    );
    await jest.runAllTimersAsync();
    const outcome = await settled;
    jest.useRealTimers();
    warn.mockRestore();
    error.mockRestore();
    if (!failure) {
      expect(outcome).toBe("done");
      expect(h.current()?.deletedAt).toBe(NOW);
    } else {
      expect(outcome).toBeInstanceOf(failure);
      expect(h.deps.rows.replaceWithDeletedStub).not.toHaveBeenCalled();
      expect(h.current()?.startMessageId).toBe("start-1");
    }
    expect(
      jest
        .mocked(h.deps.deleteDiscordMessage)
        .mock.calls.filter(([, messageId]) => messageId === "start-1").length,
    ).toBe(startCalls);
  });

  test("a rate limit longer than the deadline asks for a re-run", async () => {
    const row = guildRow();
    const h = harness(row);
    h.deps.deadlineMs = 20;
    jest
      .mocked(h.deps.deleteDiscordMessage)
      .mockRejectedValue(
        new DiscordMessageHttpError("notes deletion", 429, 60),
      );
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    await expect(deleteMeetingPermanently(input(row), h.deps)).rejects.toThrow(
      MeetingDeletionTimedOut,
    );
    warn.mockRestore();
    expect(h.deps.rows.replaceWithDeletedStub).not.toHaveBeenCalled();
  });

  test("an S3 failure is logged with the meeting and prefix", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const row = guildRow();
    const h = harness(row);
    const denied = Object.assign(new Error("Access Denied"), {
      name: "AccessDenied",
    });
    jest.mocked(h.deps.deleteS3Prefix).mockRejectedValue(denied);
    await expect(deleteMeetingPermanently(input(row), h.deps)).rejects.toBe(
      denied,
    );
    expect(error).toHaveBeenCalledWith(
      "Meeting delete could not remove stored files",
      expect.objectContaining({
        guildId: "guild-1",
        meetingId: "m1",
        prefix: FOLDER,
      }),
    );
    error.mockRestore();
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

    h.setRow(buildDeletedMeetingStub(guildRow(), "earlier", new Date(NOW)));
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

const NOW_SECONDS = Math.floor(Date.parse(NOW) / 1000);
const claimedDelivery = (leaseExpiresAt: number) => {
  const delivery = running();
  if (delivery.progress.kind !== "running") throw new Error("fixture");
  return {
    ...delivery,
    progress: {
      ...delivery.progress,
      claim: { ...delivery.progress.claim, leaseExpiresAt },
    },
  };
};

describe("delivery and upload guards", () => {
  test.each([
    {
      name: "a delivery claimed by a live worker",
      delivery: claimedDelivery(NOW_SECONDS + 60),
      refused: true,
    },
    {
      name: "a delivery whose claim has expired",
      delivery: claimedDelivery(NOW_SECONDS - 1),
      refused: false,
    },
    { name: "a pending delivery", delivery: pending(), refused: false },
    {
      name: "a blocked delivery",
      delivery: {
        ...pending(),
        progress: {
          kind: "blocked" as const,
          reason: "retry_exhausted" as const,
        },
      },
      refused: false,
    },
  ])("$name refused=$refused", async ({ delivery, refused }) => {
    const row = guildRow({ updateDelivery: delivery });
    const h = harness(row);
    const run = deleteMeetingPermanently(input(row), h.deps);
    if (refused) {
      await expect(run).rejects.toThrow("Discord posts");
      expect(h.calls).toEqual([]);
      return;
    }
    await run;
    expect(h.deps.rows.replaceWithDeletedStub).toHaveBeenCalledWith(
      expect.objectContaining({ deletedAt: NOW }),
      expect.objectContaining({ deliveryRevision: delivery.revision }),
    );
  });

  const retryJob = {
    jobId: "job-1",
    status: "running" as const,
    stages: ["notes" as const],
    requestedBy: "user-1",
    requestedAt: NOW,
    expectedNotesVersion: 1,
    replaceNotes: false,
    countedAttempts: 0,
    settingsSource: "current" as const,
    transcriptSource: "existing" as const,
    updatedAt: NOW,
  };
  const renderJob = {
    id: "render-1",
    omittedAudio: [],
    state: "pending" as const,
  };
  const claim = (leaseExpiresAt: number) => ({
    ownerInstanceId: "worker-1",
    claimId: "claim-1",
    leaseExpiresAt,
  });

  test.each([
    {
      name: "a processing retry with a live claim",
      overrides: {
        processingRetry: { ...retryJob, claim: claim(NOW_SECONDS + 60) },
      },
      refused: "reprocessing",
    },
    {
      name: "a queued processing retry",
      overrides: {
        processingRetry: { ...retryJob, status: "queued" as const },
      },
      refused: undefined,
    },
    {
      name: "a processing retry whose claim expired",
      overrides: {
        processingRetry: { ...retryJob, claim: claim(NOW_SECONDS - 1) },
      },
      refused: undefined,
    },
    {
      name: "a recording render with a live claim",
      overrides: {
        recordingJob: {
          ...renderJob,
          renderClaim: { owner: "r", expiresAt: NOW_SECONDS + 60 },
        },
      },
      refused: "preparing this meeting's audio",
    },
    {
      name: "a recording render not yet claimed",
      overrides: { recordingJob: renderJob },
      refused: undefined,
    },
    { name: "no background work", overrides: {}, refused: undefined },
  ])("$name", async ({ overrides, refused }) => {
    const row = guildRow(overrides);
    const h = harness(row);
    const run = deleteMeetingPermanently(input(row), h.deps);
    if (refused) {
      await expect(run).rejects.toThrow(refused);
      expect(h.calls).toEqual([]);
      return;
    }
    await run;
    // The observed state is pinned so a claim taken after the read fails the put.
    expect(h.deps.rows.replaceWithDeletedStub).toHaveBeenCalledWith(
      expect.anything(),
      {
        deliveryRevision: undefined,
        processingRetry: row.processingRetry,
        recordingJob: row.recordingJob,
      },
    );
  });

  const job = (
    overrides: Partial<PersonalMediaUploadJobRecord>,
  ): PersonalMediaUploadJobRecord => ({
    uploadId: "upload-1",
    ownerUserId: "user-1",
    status: "complete",
    mediaKind: "audio",
    sourceS3Key: "personal-media-uploads/user-1/upload-1/source.mp3",
    contentType: "audio/mpeg",
    fileSize: 1,
    createdAt: "2026-01-31T00:00:00.000Z",
    updatedAt: NOW,
    ...overrides,
  });

  test.each([
    {
      name: "still queued",
      upload: job({ status: "queued" }),
      refused: "still being received",
    },
    {
      name: "queued ten minutes ago",
      upload: job({ queuedAt: "2026-01-31T23:50:00.000Z" }),
      refused: "Try again in 5 minutes",
    },
    {
      name: "queued long ago",
      upload: job({ queuedAt: "2026-01-31T00:00:00.000Z" }),
      refused: undefined,
    },
  ])("a personal upload $name", async ({ upload, refused }) => {
    const row = personalRow();
    const h = harness(row);
    jest.mocked(h.deps.personalUploads.get).mockResolvedValue(upload);
    const run = deleteMeetingPermanently(input(row), h.deps);
    if (refused) {
      await expect(run).rejects.toThrow(refused);
      expect(h.calls).toEqual([]);
    } else {
      await run;
      expect(h.current()?.deletedAt).toBe(NOW);
    }
  });

  test("the deadline stops the delete and asks for a re-run", async () => {
    const row = guildRow();
    const h = harness(row);
    h.deps.deadlineMs = 20;
    jest
      .mocked(h.deps.deleteS3Prefix)
      .mockImplementation(
        (_prefix, signal) =>
          new Promise((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason)),
          ),
      );
    await expect(deleteMeetingPermanently(input(row), h.deps)).rejects.toThrow(
      MeetingDeletionTimedOut,
    );
    expect(h.deps.rows.replaceWithDeletedStub).not.toHaveBeenCalled();
    expect(h.current()?.deletedAt).toBeUndefined();
  });

  test("unmatched stored files fail closed with a logged reason", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const row = guildRow({ audioS3Key: "guild-2/elsewhere/audio.mp3" });
    const h = harness(row);
    await expect(deleteMeetingPermanently(input(row), h.deps)).rejects.toThrow(
      MeetingArtifactsUnmatched,
    );
    expect(error).toHaveBeenCalledWith(
      "Meeting delete could not match stored files",
      expect.objectContaining({ guildId: "guild-1", meetingId: "m1" }),
    );
    expect(h.calls).toEqual([]);
    error.mockRestore();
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
        manifest: {
          key: `${checkpointFolder}checkpoints/v1/1-a/manifest.json`,
        },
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

  test.each([
    {
      field: "recoveryTranscript",
      overrides: {
        recoveryTranscript: {
          checkpointRevision: 1,
          object: { key: "guild-1/other-meeting/recovery.json" },
        },
      },
    },
    {
      field: "fixtureTranscript",
      overrides: { fixtureTranscript: { key: "elsewhere/transcript.json" } },
    },
    {
      field: "checkpoint manifest",
      overrides: {
        checkpoint: {
          artifactFolder: FOLDER,
          manifest: { key: "guild-1/channel-1_m2_x/manifest.json" },
        },
      },
    },
  ])("refuses a $field key outside the meeting folders", ({ overrides }) => {
    const row = guildRow(overrides as unknown as Partial<MeetingHistory>);
    expect(() => meetingArtifactPrefixes(row)).toThrow(
      MeetingArtifactsUnmatched,
    );
    expect(() =>
      meetingArtifactPrefixes(
        guildRow({
          recoveryTranscript: {
            checkpointRevision: 1,
            object: { key: `${FOLDER}checkpoints/recovery.json` },
          },
        } as unknown as Partial<MeetingHistory>),
      ),
    ).not.toThrow();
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
  test("collects every posted message once, including in-flight posts", () => {
    const delivery = running("verified");
    if (delivery.progress.kind !== "running") throw new Error("fixture");
    const inFlight = meetingUpdateDeliverySchema.parse({
      ...delivery,
      createdCandidates: [
        {
          operationId: "older-post",
          channelId: "notes-1",
          messageId: "notes-a",
          fingerprint: "c".repeat(64),
        },
      ],
      progress: {
        ...delivery.progress,
        attempt: { ...attempt(), operations: [postOperation] },
        operations: [
          {
            operationId: postOperation.operationId,
            submission: verifiedState("posted-1"),
          },
        ],
      },
    });
    const row = guildRow({ updateDelivery: inFlight });
    expect(meetingDiscordMessages(row)).toEqual([
      { channelId: "text-1", messageId: "start-1" },
      { channelId: "text-1", messageId: "summary-1" },
      { channelId: "notes-1", messageId: "notes-a" },
      { channelId: "notes-1", messageId: "notes-b" },
      expect.objectContaining({
        channelId: postOperation.channelId,
        messageId: "posted-1",
      }),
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
    const stub = buildDeletedMeetingStub(row, "deleter-1", new Date(NOW));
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
