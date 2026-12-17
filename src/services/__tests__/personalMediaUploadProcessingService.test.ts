/** @jest-environment node */
// Register pipeline mocks before importing the processing service or its dependencies.
import {
  claimNextPersonalUpload,
  installPersonalUploadPipeline,
  mockConversionKill,
  mockUpload,
  mockUploadedObjects,
  mockWorkerRenew,
} from "../testFixtures/personalMediaUploadProcessing.fixture";
import { UnresolvedNotionMutation } from "../notionOperationLifetime";
import { maybeAutoExportCompletedMeeting } from "../notionAutomationService";
import { jest } from "@jest/globals";
import { completedTextResponse } from "../../testSupport/openaiResponse";
import {
  mockCreateResponse,
  mockGenerateSummaries,
  mockTranscribe,
} from "../../testSupport/personalMediaUploadPipelineMocks";
import { resolveGlobalTextModel } from "../modelChoiceService";
import {
  buildJob,
  buildDesktopJob,
  buildSegment,
  heldOperation,
} from "../../testSupport/personalMediaUploadFixtures";
import {
  getMeetingHistoryService,
  writeMeetingHistoryService,
} from "../meetingHistoryService";
import {
  listPersonalRecordingUploadSegments,
  markPersonalRecordingUploadSegmentProcessing,
  updateClaimedPersonalMediaUploadJobProgress,
  updateClaimedPersonalMediaUploadJobRecord,
} from "../personalMediaUploadService";
import {
  createPersonalMediaProcessingMeeting,
  processPersonalMediaUpload,
} from "../personalMediaUploadProcessingService";
import { downloadObjectToFile, uploadObjectToS3 } from "../storageService";
import { resolveMeetingNameFromSummary } from "../meetingNameService";
import { recordPersonalUploadTerminal } from "../../observability/personalUploadTrace";
import { writeMeetingUserIndexForMeetingService } from "../meetingUserIndexService";
import { processPersonalMediaUploadJob } from "../personalMediaUploadWorkerService";
import { PERSONAL_MEDIA_UPLOAD_WORKER_CLAIM_RENEWAL_MS } from "../../constants";
import type { MeetingProcessingOutcome } from "../../types/meetingProcessing";

function expectFailedFinalization(
  processing: MeetingProcessingOutcome,
  counts: {
    failedChunks: number;
    segmentCount?: number;
    processedSegmentCount?: number;
  },
) {
  expect(writeMeetingHistoryService).toHaveBeenLastCalledWith(
    expect.objectContaining({ status: "complete", processing }),
  );
  expect(updateClaimedPersonalMediaUploadJobRecord).toHaveBeenLastCalledWith(
    expect.objectContaining({ status: "failed", retryable: false }),
    "instance-1",
  );
  expect(recordPersonalUploadTerminal).toHaveBeenLastCalledWith(
    "upload-1",
    expect.objectContaining({ processing, ...counts, jobStatus: "failed" }),
  );
}

describe("personalMediaUploadProcessingService", () => {
  installPersonalUploadPipeline("processing");

  it("first personal export consumes acknowledged canonical content and original completion authority", async () => {
    mockUpload.canonicalCompletion = true;
    await processPersonalMediaUpload(buildJob(), "instance-1");
    expect(maybeAutoExportCompletedMeeting).toHaveBeenCalledTimes(1);
    const exported = jest.mocked(maybeAutoExportCompletedMeeting).mock
      .calls[0][0];
    expect(exported).toMatchObject({
      notes: "Manual canonical notes",
      notesVersion: 2,
      notesLastEditedBy: "synthetic-editor",
      notesHistory: [
        expect.objectContaining({
          version: 2,
          notes: "Manual canonical notes",
        }),
      ],
    });
    expect(exported.recovery).toBeUndefined();
  });

  describe.each(["ordinary", "desktop"])("%s finalization", (origin) => {
    const jobForOrigin = () =>
      origin === "desktop" ? buildDesktopJob() : buildJob();
    beforeEach(() => {
      mockUpload.segments = [buildSegment(0)];
    });

    it.each([{ summarySentence: "Summary" }, { summaryLabel: "Label" }])(
      "accepts a one-field summary: %j",
      async (summaries) => {
        mockGenerateSummaries.mockResolvedValueOnce(summaries);
        await processPersonalMediaUpload(
          { ...jobForOrigin(), attempts: 3 },
          "instance-1",
        );
        expect(writeMeetingHistoryService).toHaveBeenLastCalledWith(
          expect.objectContaining({
            processing: {
              transcription: "ready",
              notes: "generated",
              summary: "generated",
            },
          }),
        );
      },
    );

    it("avoids caching unique personal recording inputs on capable notes models", async () => {
      jest.mocked(resolveGlobalTextModel).mockResolvedValueOnce({
        model: "gpt-6.1-sol",
        params: undefined,
      });

      const controller = new AbortController();
      await processPersonalMediaUpload(
        { ...jobForOrigin(), attempts: 3 },
        "instance-1",
        controller.signal,
      );

      expect(mockCreateResponse).toHaveBeenCalledWith(
        expect.objectContaining({
          model: "gpt-6.1-sol",
          input: [{ role: "user", content: "notes" }],
          prompt_cache_options: { mode: "explicit", ttl: "30m" },
        }),
        { signal: controller.signal },
      );
    });

    it("does not blame transcription for a source download failure", async () => {
      jest
        .mocked(downloadObjectToFile)
        .mockRejectedValueOnce(new Error("download failed"));
      await processPersonalMediaUpload(
        { ...jobForOrigin(), attempts: 3 },
        "instance-1",
      );
      expect(mockTranscribe).not.toHaveBeenCalled();
      expect(writeMeetingHistoryService).toHaveBeenLastCalledWith(
        expect.objectContaining({
          processing: { notes: "skipped", summary: "skipped" },
        }),
      );
      expect(recordPersonalUploadTerminal).toHaveBeenLastCalledWith(
        "upload-1",
        expect.objectContaining({
          jobStatus: "failed",
          processing: { notes: "skipped", summary: "skipped" },
        }),
      );
    });

    it.each(["   ", "", "<@123456789012345678>"])(
      "requeues then fails blank sanitized notes (%s)",
      async (content) => {
        mockCreateResponse.mockResolvedValue(completedTextResponse(content));
        await processPersonalMediaUpload(
          { ...jobForOrigin(), attempts: 2 },
          "instance-1",
        );
        expect(
          updateClaimedPersonalMediaUploadJobRecord,
        ).toHaveBeenLastCalledWith(
          expect.objectContaining({ status: "queued", retryable: true }),
          "instance-1",
        );
        expect(writeMeetingHistoryService).not.toHaveBeenCalled();
        expect(recordPersonalUploadTerminal).not.toHaveBeenCalled();
        await processPersonalMediaUpload(
          { ...jobForOrigin(), attempts: 3 },
          "instance-1",
        );
        expectFailedFinalization(
          {
            transcription: "ready",
            notes: "failed",
            summary: "skipped",
          },
          { failedChunks: 0 },
        );
        expect(mockGenerateSummaries).not.toHaveBeenCalled();
      },
    );

    it.each([2, 3])(
      "preserves generated outcomes when naming fails on attempt %s",
      async (attempts) => {
        jest
          .mocked(resolveMeetingNameFromSummary)
          .mockRejectedValueOnce(new Error("database unavailable"));
        await processPersonalMediaUpload(
          { ...jobForOrigin(), attempts },
          "instance-1",
        );
        expect(
          updateClaimedPersonalMediaUploadJobRecord,
        ).toHaveBeenLastCalledWith(
          expect.objectContaining({
            status: attempts === 3 ? "failed" : "queued",
            retryable: attempts < 3,
          }),
          "instance-1",
        );
        if (attempts < 3) {
          expect(writeMeetingHistoryService).not.toHaveBeenCalled();
          expect(recordPersonalUploadTerminal).not.toHaveBeenCalled();
        } else {
          const processing = {
            transcription: "ready",
            notes: "generated",
            summary: "generated",
          };
          expect(writeMeetingHistoryService).toHaveBeenLastCalledWith(
            expect.objectContaining({ status: "complete", processing }),
          );
          expect(recordPersonalUploadTerminal).toHaveBeenLastCalledWith(
            "upload-1",
            expect.objectContaining({
              processing,
              failedChunks: 0,
              jobStatus: "failed",
            }),
          );
        }
      },
    );
  });

  it("fences initialization after a held index while the durable claim remains valid", async () => {
    const held = heldOperation();
    jest
      .mocked(writeMeetingUserIndexForMeetingService)
      .mockImplementationOnce(held.wait);
    const controller = new AbortController();
    const initialization = createPersonalMediaProcessingMeeting(
      buildJob(),
      "instance-1",
      controller.signal,
    );
    await held.started;
    controller.abort(new Error("synthetic fence"));
    held.release();
    await expect(initialization).rejects.toThrow("synthetic fence");
    expect(updateClaimedPersonalMediaUploadJobRecord).not.toHaveBeenCalled();
  });

  it.each(["download", "list"] as const)(
    "fences canonical writes after a held %s with a valid claim",
    async (boundary) => {
      mockUpload.segments = [buildSegment(0)];
      const held = heldOperation();
      if (boundary === "download") {
        const download = jest
          .mocked(downloadObjectToFile)
          .getMockImplementation()!;
        jest
          .mocked(downloadObjectToFile)
          .mockImplementationOnce(async (...args) => {
            await held.wait();
            return download(...args);
          });
      } else {
        jest
          .mocked(listPersonalRecordingUploadSegments)
          .mockImplementationOnce(async () => mockUpload.segments)
          .mockImplementationOnce(async () => {
            await held.wait();
            return mockUpload.segments;
          });
      }
      const controller = new AbortController();
      const processing = processPersonalMediaUpload(
        buildDesktopJob(),
        "instance-1",
        controller.signal,
      );
      await held.started;
      controller.abort(new Error("synthetic fence"));
      held.release();
      await expect(processing).rejects.toThrow("synthetic fence");
      expect(
        markPersonalRecordingUploadSegmentProcessing,
      ).toHaveBeenCalledTimes(boundary === "download" ? 0 : 1);
      expect(
        updateClaimedPersonalMediaUploadJobProgress,
      ).not.toHaveBeenCalled();
      expect(updateClaimedPersonalMediaUploadJobRecord).not.toHaveBeenCalled();
      expect(writeMeetingHistoryService).not.toHaveBeenCalled();
    },
  );

  it("keeps held indexing running after the terminal write and tolerates an unknown subsequent automatic export", async () => {
    jest.useFakeTimers({ now: 100_000 });
    claimNextPersonalUpload();
    const held = heldOperation();
    const provider = heldOperation();
    let finishRenewal!: (value: boolean) => void;
    mockTranscribe.mockImplementationOnce(async () => {
      await provider.wait();
      return { text: "synthetic transcript" };
    });
    mockWorkerRenew.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishRenewal = resolve;
        }),
    );
    jest
      .mocked(writeMeetingUserIndexForMeetingService)
      .mockImplementationOnce(async () => undefined)
      .mockImplementationOnce(held.wait);
    try {
      const processing = processPersonalMediaUploadJob(buildJob());
      await provider.started;
      await jest.advanceTimersByTimeAsync(
        PERSONAL_MEDIA_UPLOAD_WORKER_CLAIM_RENEWAL_MS + 1,
      );
      provider.release();
      await held.started;
      expect(mockUpload.workerJob?.status).toBe("complete");
      await jest.advanceTimersByTimeAsync(
        PERSONAL_MEDIA_UPLOAD_WORKER_CLAIM_RENEWAL_MS + 1,
      );
      finishRenewal(false);
      await Promise.resolve();
      expect(mockWorkerRenew).toHaveBeenCalledTimes(1);
      held.release();
      provider.release();
      await processing;
      expect(writeMeetingUserIndexForMeetingService).toHaveBeenCalledTimes(2);
      jest
        .mocked(maybeAutoExportCompletedMeeting)
        .mockRejectedValueOnce(
          new UnresolvedNotionMutation(new Error("synthetic lost response")),
        );
      claimNextPersonalUpload();
      await expect(
        processPersonalMediaUploadJob(buildJob()),
      ).resolves.toBeUndefined();
      expect(mockUpload.workerJob?.status).toBe("complete");
    } finally {
      held.release();
      jest.useRealTimers();
    }
  });

  it("acknowledges terminal disposition before awaiting ancillary indexing", async () => {
    const held = heldOperation();
    jest
      .mocked(writeMeetingUserIndexForMeetingService)
      .mockImplementationOnce(held.wait);
    const durable = jest.fn();
    const processing = processPersonalMediaUpload(
      buildJob(),
      "instance-1",
      undefined,
      durable,
    );
    await held.started;
    const acknowledgedWhileHeld = durable.mock.calls.length;
    expect(updateClaimedPersonalMediaUploadJobRecord).toHaveBeenCalledWith(
      expect.objectContaining({ status: "complete" }),
      "instance-1",
    );
    held.release();
    await processing;
    expect(acknowledgedWhileHeld).toBe(1);
    expect(durable).toHaveBeenCalledTimes(1);
  });

  it("personal conversion cancellation retains the actual encoder until its terminal event", async () => {
    mockUpload.holdConversion = true;
    const controller = new AbortController();
    let settled = false;
    const processing = processPersonalMediaUpload(
      buildJob(),
      "instance-1",
      controller.signal,
    );
    const outcome = processing.then(
      () => {
        settled = true;
        return "complete";
      },
      () => {
        settled = true;
        return "interrupted";
      },
    );
    while (!mockUpload.conversionEnd)
      await new Promise((done) => setImmediate(done));
    controller.abort(new Error("synthetic stop"));
    expect(mockConversionKill).toHaveBeenCalledWith("SIGTERM");
    expect(settled).toBe(false);
    mockUpload.conversionEnd();
    mockUpload.conversionEnd = undefined;
    mockUpload.holdConversion = false;
    expect(await outcome).toBe("interrupted");
    expect(mockTranscribe).not.toHaveBeenCalled();
    expect(uploadObjectToS3).not.toHaveBeenCalled();
  });

  it("fences a provider result returned after processing ownership is lost", async () => {
    let resume!: (value: { text: string }) => void;
    const held = new Promise<{ text: string }>((resolve) => {
      resume = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    mockTranscribe.mockImplementationOnce(() => {
      entered();
      return held;
    });
    const controller = new AbortController();
    const processing = processPersonalMediaUpload(
      buildJob(),
      "instance-1",
      controller.signal,
    );
    await started;
    expect(mockTranscribe.mock.calls[0][1]?.signal).toBe(controller.signal);
    controller.abort(new Error("synthetic ownership loss"));
    resume({ text: "late synthetic transcript" });
    await expect(processing).rejects.toThrow("synthetic ownership loss");
    expect(writeMeetingHistoryService).not.toHaveBeenCalled();
    expect(updateClaimedPersonalMediaUploadJobRecord).not.toHaveBeenCalled();
    expect(uploadObjectToS3).not.toHaveBeenCalled();
  });

  it("reports unavailable segment counts when every progress read fails", async () => {
    jest
      .mocked(listPersonalRecordingUploadSegments)
      .mockRejectedValue(new Error("database unavailable"));
    await processPersonalMediaUpload(
      { ...buildDesktopJob(), attempts: 3 },
      "instance-1",
    );
    expect(updateClaimedPersonalMediaUploadJobRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "failed" }),
      "instance-1",
    );
    expect(recordPersonalUploadTerminal).toHaveBeenLastCalledWith(
      "upload-1",
      expect.objectContaining({
        processedSegmentCount: null,
        segmentCount: null,
        jobStatus: "failed",
      }),
    );
  });

  it("requeues a final progress read failure before the last attempt", async () => {
    mockUpload.segments = [buildSegment(0)];
    jest
      .mocked(listPersonalRecordingUploadSegments)
      .mockImplementation(async () => {
        if (
          mockUploadedObjects.has(
            "personal/user-1/upload-1/attempt-2/transcript.json",
          )
        )
          throw new Error("progress unavailable");
        return mockUpload.segments;
      });
    await processPersonalMediaUpload(
      { ...buildDesktopJob(), attempts: 2 },
      "instance-1",
    );
    expect(updateClaimedPersonalMediaUploadJobRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "queued", retryable: true }),
      "instance-1",
    );
    expect(writeMeetingHistoryService).not.toHaveBeenCalled();
    expect(recordPersonalUploadTerminal).not.toHaveBeenCalled();
  });

  it.each(["naming", "progress", "persistent progress"])(
    "retains partial outcomes and counts after final %s failure",
    async (boundary) => {
      mockUpload.segments = [buildSegment(0), buildSegment(1)];
      mockTranscribe
        .mockResolvedValueOnce({ text: "usable transcript" })
        .mockRejectedValueOnce(new Error("provider unavailable"));
      if (boundary === "naming") {
        jest
          .mocked(resolveMeetingNameFromSummary)
          .mockRejectedValueOnce(new Error("database unavailable"));
      } else {
        let rejected = false;
        jest
          .mocked(listPersonalRecordingUploadSegments)
          .mockImplementation(async () => {
            if (
              (!rejected || boundary === "persistent progress") &&
              mockUploadedObjects.has(
                "personal/user-1/upload-1/attempt-3/transcript.json",
              )
            ) {
              rejected = true;
              throw new Error("progress unavailable");
            }
            return mockUpload.segments;
          });
      }
      await processPersonalMediaUpload(
        { ...buildDesktopJob(), attempts: 3 },
        "instance-1",
      );
      expectFailedFinalization(
        {
          transcription: "partial",
          notes: "generated",
          summary: "generated",
        },
        {
          failedChunks: 1,
          processedSegmentCount: 1,
          segmentCount: 2,
        },
      );
    },
  );

  it("persists a personal attendee participant before processing", async () => {
    await createPersonalMediaProcessingMeeting(buildJob(), "instance-1");

    expect(writeMeetingHistoryService).toHaveBeenCalledWith(
      expect.objectContaining({
        guildId: "personal:user-1",
        channelId_timestamp: "personal#2026-01-06T18:00:00.000Z",
        ownershipScope: "personal",
        ownerUserId: "user-1",
        participants: [
          {
            id: "user-1",
            username: "Me",
            displayName: "Me",
          },
        ],
      }),
    );
    expect(updateClaimedPersonalMediaUploadJobRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        uploadId: "upload-1",
        meetingGuildId: "personal:user-1",
        meetingId: "upload-1",
        channelId_timestamp: "personal#2026-01-06T18:00:00.000Z",
      }),
      "instance-1",
    );
  });

  it("keeps an S3 artifact failure as a failed job", async () => {
    jest
      .mocked(uploadObjectToS3)
      .mockRejectedValueOnce(new Error("S3 unavailable"));

    await processPersonalMediaUpload(
      { ...buildJob(), attempts: 3 },
      "instance-1",
    );

    expect(updateClaimedPersonalMediaUploadJobRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "failed", retryable: false }),
      "instance-1",
    );
    expect(writeMeetingHistoryService).toHaveBeenLastCalledWith(
      expect.objectContaining({
        processing: {
          transcription: "ready",
          notes: "generated",
          summary: "generated",
        },
      }),
    );
  });

  it("records an empty summary helper result as failed", async () => {
    mockGenerateSummaries.mockResolvedValue({});

    await processPersonalMediaUpload(buildJob(), "instance-1");

    expect(writeMeetingHistoryService).toHaveBeenLastCalledWith(
      expect.objectContaining({
        processing: {
          transcription: "ready",
          notes: "generated",
          summary: "failed",
        },
      }),
    );
  });

  it("retains resolved outcomes when the first final history write fails", async () => {
    jest
      .mocked(writeMeetingHistoryService)
      .mockRejectedValueOnce(new Error("history unavailable"))
      .mockResolvedValueOnce(undefined);

    await processPersonalMediaUpload(
      { ...buildJob(), attempts: 3 },
      "instance-1",
    );

    expect(writeMeetingHistoryService).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: "complete",
        processing: {
          transcription: "ready",
          notes: "generated",
          summary: "generated",
        },
      }),
    );
    expect(updateClaimedPersonalMediaUploadJobRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "failed" }),
      "instance-1",
    );
  });

  it("preserves a valid completed history when the job completion write fails", async () => {
    mockUpload.segments = [buildSegment(0)];
    jest
      .mocked(updateClaimedPersonalMediaUploadJobRecord)
      .mockRejectedValueOnce(new Error("job metadata failed"))
      .mockResolvedValueOnce(true);
    jest.mocked(getMeetingHistoryService).mockResolvedValue({
      guildId: "personal:user-1",
      channelId_timestamp: "personal#2026-01-06T18:00:00.000Z",
      meetingId: "upload-1",
      channelId: "personal",
      timestamp: "2026-01-06T18:00:00.000Z",
      notes: "Generated notes",
      participants: [],
      duration: 1,
      transcribeMeeting: true,
      generateNotes: true,
      status: "complete",
      processing: {
        transcription: "ready",
        notes: "generated",
        summary: "generated",
      },
    });

    await processPersonalMediaUpload(
      { ...buildDesktopJob(), attempts: 3 },
      "instance-1",
    );

    expect(writeMeetingHistoryService).toHaveBeenCalledTimes(1);
    expect(writeMeetingHistoryService).toHaveBeenLastCalledWith(
      expect.objectContaining({
        notes: "Generated notes",
        processing: expect.objectContaining({ transcription: "ready" }),
      }),
    );
    expect(recordPersonalUploadTerminal).toHaveBeenLastCalledWith(
      "upload-1",
      expect.objectContaining({
        jobStatus: "failed",
        processing: {
          transcription: "ready",
          notes: "generated",
          summary: "generated",
        },
      }),
    );
  });
});
