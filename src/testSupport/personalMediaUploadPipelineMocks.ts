import { expect, jest } from "@jest/globals";
import type { PersonalMediaUploadRepository } from "../repositories/personalMediaUploadRepository";
import type { MeetingSummaries } from "../services/meetingSummaryService";
import type {
  listPersonalRecordingUploadSegments,
  markPersonalRecordingUploadSegmentFailed,
  markPersonalRecordingUploadSegmentProcessed,
  markPersonalRecordingUploadSegmentProcessing,
  updateClaimedPersonalMediaUploadJobProgress,
  updateClaimedPersonalMediaUploadJobRecord,
} from "../services/personalMediaUploadService";
import type {
  MeetingHistory,
  PersonalMediaClaim,
  PersonalMediaUploadJobRecord,
  PersonalRecordingSegmentRecord,
} from "../types/db";
import { completedTextResponse } from "./openaiResponse";

/**
 * Test doubles for the personal upload pipeline. jest.mock factories load this
 * module with jest.requireActual, which shares the instance the test imports.
 * It must not import any module it stands in for, or loading it from inside
 * that module's factory would recurse. Mocked collaborators are passed in
 * through getters because factories run before the test's own constants exist.
 */

export const mockTranscribe =
  jest.fn<
    (
      request?: unknown,
      options?: { signal?: AbortSignal },
    ) => Promise<{ text: string }>
  >();
export const mockCreateResponse =
  jest.fn<() => Promise<ReturnType<typeof completedTextResponse>>>();
export const mockGenerateSummaries = jest.fn<() => Promise<MeetingSummaries>>();

export function resetModelMocks() {
  mockTranscribe.mockResolvedValue({ text: "segment transcript" });
  mockCreateResponse.mockResolvedValue(
    completedTextResponse("Generated notes"),
  );
  mockGenerateSummaries.mockResolvedValue({
    summarySentence: "Summary",
    summaryLabel: "Label",
  });
}

export function expectEmptyUploadWithoutNotes(writeHistory: unknown) {
  expect(mockCreateResponse).not.toHaveBeenCalled();
  expect(writeHistory).toHaveBeenLastCalledWith(
    expect.objectContaining({
      notes: "",
      processing: {
        transcription: "empty",
        notes: "skipped",
        summary: "skipped",
      },
    }),
  );
}

// Stands in for an editor saving notes between the terminal write and its
// acknowledgement, so export must use the canonical record it gets back.
const withManualCanonicalNotes = (history: MeetingHistory) => ({
  ...history,
  notes: "Manual canonical notes",
  notesVersion: 2,
  notesLastEditedBy: "synthetic-editor",
  notesHistory: [
    {
      version: 2,
      notes: "Manual canonical notes",
      editedBy: "synthetic-editor",
      editedAt: history.timestamp,
    },
  ],
  recovery: {
    disposition: "needs_reconciliation",
    stage: "delivery",
    reason: "delivery_uncertain",
  },
});

export function createPersonalMediaUploadRepositoryFake(state: {
  claim: PersonalMediaUploadRepository["claim"];
  renewClaim: PersonalMediaUploadRepository["renewClaim"];
  getJob: () => PersonalMediaUploadJobRecord | undefined;
  setJob: (job: PersonalMediaUploadJobRecord) => void;
  isCanonicalCompletion: () => boolean;
  writeHistory: (history: MeetingHistory) => Promise<unknown>;
  saveTerminal: (
    job: PersonalMediaUploadJobRecord,
    instanceId: string,
  ) => Promise<boolean>;
}) {
  return {
    getPersonalMediaUploadRepository: () => ({
      claim: state.claim,
      renewClaim: state.renewClaim,
      get: async () => state.getJob(),
      writeHistory: async (
        history: MeetingHistory,
        claim: PersonalMediaClaim,
        terminal?: PersonalMediaUploadJobRecord,
      ) => {
        await state.writeHistory(history);
        if (terminal) {
          if (state.getJob()) state.setJob(terminal);
          const saved = await state.saveTerminal(terminal, claim.instanceId);
          if (!saved) return { kind: "stale" as const };
        }
        return {
          kind: "committed" as const,
          history:
            state.isCanonicalCompletion() && terminal?.status === "complete"
              ? withManualCanonicalNotes(history)
              : history,
        };
      },
    }),
  };
}

export const personalMediaUploadServiceModuleMock = () => ({
  listPersonalRecordingUploadSegments: jest.fn(async () => []),
  markPersonalRecordingUploadSegmentFailed: jest.fn(
    async (segment: unknown) => segment,
  ),
  markPersonalRecordingUploadSegmentProcessed: jest.fn(
    async (segment: unknown) => segment,
  ),
  markPersonalRecordingUploadSegmentProcessing: jest.fn(
    async (segment: unknown) => segment,
  ),
  markPersonalRecordingUploadSegmentsFailed: jest.fn(async () => undefined),
  updateClaimedPersonalMediaUploadJobProgress: jest.fn(async () => false),
  updateClaimedPersonalMediaUploadJobRecord: jest.fn(async () => false),
});

/**
 * Default behaviour for the mocked personal media upload service: segments
 * live in one in-memory list and every claimed write succeeds.
 */
export function installPersonalMediaUploadServiceFake(
  service: {
    list: typeof listPersonalRecordingUploadSegments;
    markProcessing: typeof markPersonalRecordingUploadSegmentProcessing;
    markProcessed: typeof markPersonalRecordingUploadSegmentProcessed;
    markFailed: typeof markPersonalRecordingUploadSegmentFailed;
    updateProgress: typeof updateClaimedPersonalMediaUploadJobProgress;
    updateRecord: typeof updateClaimedPersonalMediaUploadJobRecord;
  },
  store: {
    get: () => PersonalRecordingSegmentRecord[];
    set: (segments: PersonalRecordingSegmentRecord[]) => void;
  },
) {
  const replace = (next: PersonalRecordingSegmentRecord) => {
    store.set(
      store
        .get()
        .map((segment) =>
          segment.segmentKey === next.segmentKey ? next : segment,
        ),
    );
    return next;
  };
  jest.mocked(service.list).mockImplementation(async () => store.get());
  jest
    .mocked(service.markProcessing)
    .mockImplementation(async (segment) =>
      replace({ ...segment, status: "processing" }),
    );
  jest
    .mocked(service.markProcessed)
    .mockImplementation(async (segment, options) =>
      replace({
        ...segment,
        status: "processed",
        transcriptS3Key: options?.transcriptS3Key ?? segment.transcriptS3Key,
      }),
    );
  jest.mocked(service.markFailed).mockImplementation(async (segment, error) =>
    replace({
      ...segment,
      status: "failed",
      errorMessage: error instanceof Error ? error.message : "failed",
    }),
  );
  jest.mocked(service.updateProgress).mockResolvedValue(true);
  jest.mocked(service.updateRecord).mockResolvedValue(true);
}

export const createStorageServiceFake = (
  getObjects: () => Map<string, string | Buffer>,
) => ({
  downloadObjectToFile: jest.fn(
    async (_key: string, destinationPath: string) => {
      const fs = await import("node:fs/promises");
      await fs.writeFile(destinationPath, Buffer.from("source"));
      return true;
    },
  ),
  fetchJsonFromS3: jest.fn(async (key: string) => {
    const raw = getObjects().get(key);
    return typeof raw === "string" ? JSON.parse(raw) : undefined;
  }),
  uploadObjectToS3: jest.fn(async (key: string, body: string | Buffer) => {
    getObjects().set(key, body);
    return key;
  }),
});
