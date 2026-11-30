import type { MeetingHistory } from "../../src/types/db";
import {
  processingRetryJobSchema,
  type ProcessingRetryJob,
} from "../../src/types/meetingProcessingRetry";
import {
  getProcessingRetryEligibility,
  notesEditedByPerson,
} from "../../src/services/processingRetryEligibility";
import { history } from "../types/meetingUpdateDelivery.fixture";

const iso = "2026-10-28T12:00:00.000Z";
const generatedNotes = "Generated synthetic notes";
const pointer = {};
const failedNotes = {
  transcription: "ready",
  notes: "failed",
  summary: "skipped",
} as const;
const partialNotes = {
  transcription: "partial",
  notes: "generated",
  summary: "generated",
} as const;
const base: MeetingHistory = {
  ...history(),
  status: "complete",
  transcriptS3Key: "t/transcript.json",
  audioS3Key: "t/audio.mp3",
  notes: undefined,
};
const job = (patch: Partial<ProcessingRetryJob>): ProcessingRetryJob =>
  processingRetryJobSchema.parse({
    jobId: "job-1",
    status: "queued",
    stages: ["notes", "summary"],
    requestedBy: "user-1",
    requestedAt: iso,
    expectedNotesVersion: 1,
    replaceNotes: false,
    countedAttempts: 1,
    settingsSource: "snapshot",
    transcriptSource: "existing",
    updatedAt: iso,
    ...patch,
  });
const eligibility = (patch: object) =>
  getProcessingRetryEligibility({ ...base, ...patch });

test.each([
  [
    "transcription failed with checkpoint",
    {
      processing: {
        transcription: "failed",
        notes: "skipped",
        summary: "skipped",
      },
      checkpoint: pointer,
    },
    ["transcription", "notes", "summary"],
    "checkpoint",
  ],
  [
    "transcription failed without checkpoint",
    { processing: { transcription: "failed", notes: "skipped" } },
    ["transcription", "notes", "summary"],
    "mixed",
  ],
  [
    "notes failed",
    {
      processing: {
        transcription: "ready",
        notes: "failed",
        summary: "skipped",
      },
      notes: undefined,
    },
    ["notes", "summary"],
    "existing",
  ],
  [
    "summary failed only",
    {
      processing: {
        transcription: "ready",
        notes: "generated",
        summary: "failed",
      },
      notes: generatedNotes,
    },
    ["summary"],
    "existing",
  ],
  [
    "notes failed without a usable transcript",
    {
      processing: { transcription: "ready", notes: "failed" },
      transcriptS3Key: undefined,
    },
    ["transcription", "notes", "summary"],
    "mixed",
  ],
])("%s selects its stages", (_, patch, stages, transcriptSource) => {
  expect(eligibility(patch)).toEqual({
    eligible: true,
    stages,
    transcriptSource,
    requiresReplaceConfirm: false,
  });
});

test("partial transcript with generated notes requires replace confirmation", () => {
  expect(
    eligibility({ processing: partialNotes, notes: generatedNotes }),
  ).toEqual({
    eligible: true,
    stages: ["transcription", "notes", "summary"],
    transcriptSource: "mixed",
    requiresReplaceConfirm: true,
  });
});

test("a partial transcript with another failure still retries that failure", () => {
  expect(
    eligibility({
      processing: { ...failedNotes, transcription: "partial" },
      processingRetry: job({ status: "succeeded" }),
    }),
  ).toMatchObject({ eligible: true, stages: ["notes", "summary"] });
});

test.each([
  ["personal_meeting", { ownershipScope: "personal" }],
  ["processing_in_progress", { status: "processing" }],
  [
    "processing_in_progress",
    { processing: failedNotes, recovery: { disposition: "pending" } },
  ],
  ["no_processing_record", { processing: undefined }],
  [
    "nothing_failed",
    { processing: { transcription: "empty", notes: "skipped" } },
  ],
  [
    "job_active",
    { processing: failedNotes, processingRetry: job({ status: "queued" }) },
  ],
  [
    "job_active",
    { processing: failedNotes, processingRetry: job({ status: "running" }) },
  ],
  [
    "capture_incomplete",
    {
      processing: partialNotes,
      processingRetry: job({
        status: "failed",
        failureReason: "nothing_to_retry",
      }),
    },
  ],
  [
    "capture_incomplete",
    { processing: partialNotes, processingRetry: job({ status: "succeeded" }) },
  ],
  [
    "source_missing",
    { processing: { transcription: "failed" }, audioS3Key: undefined },
  ],
  [
    "source_missing",
    {
      processing: {
        transcription: "ready",
        notes: "generated",
        summary: "failed",
      },
      notes: " ",
    },
  ],
  [
    "notes_edited",
    {
      processing: partialNotes,
      notes: generatedNotes,
      notesVersion: 2,
      notesHistory: [
        {
          version: 2,
          notes: "x",
          editedBy: "u",
          editedAt: iso,
          source: { type: "web_editor" },
        },
      ],
    },
  ],
])("is not eligible: %s", (reason, patch) => {
  expect(eligibility(patch)).toEqual({ eligible: false, reason });
});

test.each([
  [undefined, [], false],
  [1, [], false],
  [
    2,
    [{ version: 2, source: { type: "processing_retry", jobId: "j" } }],
    false,
  ],
  [2, [{ version: 2 }], true],
  [2, [{ version: 2, source: { type: "web_editor" } }], true],
  [3, [{ version: 3, source: { type: "processing_retry", jobId: "j" } }], true],
])(
  "notesVersion %p with history %j is person-edited: %p",
  (notesVersion, entries, expected) => {
    expect(
      notesEditedByPerson({
        notesVersion,
        notesHistory: entries.map((e) => ({
          notes: "n",
          editedBy: "u",
          editedAt: iso,
          ...e,
        })),
      }),
    ).toBe(expected);
  },
);

describe("a lifecycle version 2 row with its finish marker", () => {
  const delivering = {
    lifecycleVersion: 2 as const,
    processing: failedNotes,
    finish: { attempts: 0, phase: "deliver" as const },
  };

  test("is blocked while the marker is present", () => {
    expect(eligibility(delivering)).toEqual({
      eligible: false,
      reason: "processing_in_progress",
    });
  });

  test("is eligible after the finish marker is released", () => {
    expect(eligibility({ ...delivering, finish: undefined })).toMatchObject({
      eligible: true,
      stages: ["notes", "summary"],
    });
  });

  test("leaves a legacy row with a finish field unchanged", () => {
    expect(
      eligibility({ ...delivering, lifecycleVersion: undefined }),
    ).toMatchObject({ eligible: true, stages: ["notes", "summary"] });
  });
});
