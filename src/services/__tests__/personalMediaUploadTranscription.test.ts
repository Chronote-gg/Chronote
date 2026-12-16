/** @jest-environment node */
import {
  installPersonalUploadPipeline,
  mockConcatLists,
  mockUpload,
  mockUploadedObjects,
} from "../testFixtures/personalMediaUploadProcessing.fixture";
import { jest } from "@jest/globals";
import {
  expectEmptyUploadWithoutNotes,
  mockCreateResponse,
  mockTranscribe,
} from "../../testSupport/personalMediaUploadPipelineMocks";
import {
  mockIsDesktopDiarizationEnabled,
  mockRequestDiarization,
} from "../../testSupport/deepgramDiarizationMock";
import {
  buildJob,
  buildDesktopJob,
  buildSegment,
  buildDesktopJobWithSystemSource,
  buildMicAndSystemSegments,
  twoSpeakerDiarizationResult,
} from "../../testSupport/personalMediaUploadFixtures";
import { writeMeetingHistoryService } from "../meetingHistoryService";
import {
  markPersonalRecordingUploadSegmentProcessed,
  markPersonalRecordingUploadSegmentProcessing,
  updateClaimedPersonalMediaUploadJobProgress,
  updateClaimedPersonalMediaUploadJobRecord,
} from "../personalMediaUploadService";
import { processPersonalMediaUpload } from "../personalMediaUploadProcessingService";
import { getLangfuseChatPrompt } from "../langfusePromptService";
import {
  downloadObjectToFile,
  fetchJsonFromS3,
  uploadObjectToS3,
} from "../storageService";
import { TRANSCRIPTION_FAILURE_PLACEHOLDER } from "../../constants";
import { recordPersonalUploadTerminal } from "../../observability/personalUploadTrace";
import {
  DeepgramRequestError,
  type DiarizationResult,
} from "../deepgramDiarizationService";
import { DIARIZED_PARTICIPANT_ROSTER } from "../personalRecordingDiarizedSource";
import type { TranscriptSegment } from "../../types/transcript";

function seedCachedAndPendingSegments(transcriptS3Key: string, text: string) {
  const cached = { ...buildSegment(0, "processed"), transcriptS3Key };
  mockUpload.segments = [cached, buildSegment(1)];
  mockUploadedObjects.set(
    transcriptS3Key,
    JSON.stringify({
      segment: {
        userId: "user-1",
        username: "Me",
        displayName: "Me",
        startedAt: cached.startedAt,
        text,
        source: "desktop_recording",
      },
    }),
  );
}

function readUploadedTranscript(): {
  text: string;
  segments: TranscriptSegment[];
} {
  const body = [...mockUploadedObjects].find(([key]) =>
    /\/attempt-\d+\/transcript\.json$/.test(key),
  )?.[1];
  return JSON.parse(String(body));
}

describe("personalMediaUploadProcessingService", () => {
  installPersonalUploadPipeline("transcription");

  it("processes recording segments independently and stores transcript artifacts", async () => {
    mockUpload.segments = [buildSegment(0), buildSegment(1)];

    await processPersonalMediaUpload(buildDesktopJob(), "instance-1");

    expect(mockTranscribe).toHaveBeenCalledTimes(2);
    expect(markPersonalRecordingUploadSegmentProcessed).toHaveBeenCalledTimes(
      2,
    );
    expect(mockUpload.segments).toEqual([
      expect.objectContaining({
        status: "processed",
        transcriptS3Key:
          "personal/user-1/upload-1/attempt-1/segments/owner_mic-000000.transcript.json",
      }),
      expect.objectContaining({
        status: "processed",
        transcriptS3Key:
          "personal/user-1/upload-1/attempt-1/segments/owner_mic-000001.transcript.json",
      }),
    ]);
    expect(
      updateClaimedPersonalMediaUploadJobProgress,
    ).toHaveBeenLastCalledWith(
      expect.objectContaining({
        uploadId: "upload-1",
        instanceId: "instance-1",
        segmentCount: 2,
        uploadedSegmentCount: 2,
        processedSegmentCount: 2,
      }),
    );
    expect(updateClaimedPersonalMediaUploadJobRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: "complete",
        segmentCount: 2,
        processedSegmentCount: 2,
      }),
      "instance-1",
    );
  });

  it("skips desktop sources that did not produce segments", async () => {
    mockUpload.segments = [buildSegment(0)];
    const job = buildDesktopJobWithSystemSource();

    await processPersonalMediaUpload(job, "instance-1");

    expect(mockTranscribe).toHaveBeenCalledTimes(1);
    expect(markPersonalRecordingUploadSegmentProcessed).toHaveBeenCalledTimes(
      1,
    );
    expect(mockUpload.segments).toEqual([
      expect.objectContaining({ sourceId: "owner_mic", status: "processed" }),
    ]);
    expect(updateClaimedPersonalMediaUploadJobRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: "complete",
        segmentCount: 1,
        processedSegmentCount: 1,
      }),
      "instance-1",
    );
  });

  it("transcribes an unsegmented desktop file with its source identity and processing signal", async () => {
    const sourceS3Key = "sources/system.wav";
    const job = buildDesktopJob();
    job.sourceManifest = [
      {
        sourceId: "system_output",
        kind: "system_output",
        label: "System/Other",
        sourceS3Key,
      },
    ];
    const original = structuredClone(job);
    const { signal } = new AbortController();

    await processPersonalMediaUpload(job, "instance-1", signal);

    expect(job).toEqual(original);
    expect(downloadObjectToFile).toHaveBeenCalledWith(
      sourceS3Key,
      expect.any(String),
      signal,
    );
    expect(mockTranscribe).toHaveBeenCalledTimes(1);
    expect(mockTranscribe.mock.calls[0][1]?.signal).toBe(signal);
    expect(markPersonalRecordingUploadSegmentProcessing).not.toHaveBeenCalled();
    expect(readUploadedTranscript().segments).toEqual([
      expect.objectContaining({
        userId: "system:upload-1",
        displayName: "System/Other",
        source: "desktop_recording",
        startedAt: job.createdAt,
        text: "segment transcript",
      }),
    ]);
    expect(updateClaimedPersonalMediaUploadJobRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: "complete",
        durationSeconds: 1,
        segmentCount: 0,
      }),
      "instance-1",
    );
  });

  it("reuses processed segment transcript artifacts on retry", async () => {
    const processedSegment = {
      ...buildSegment(0, "processed"),
      transcriptS3Key:
        "personal/user-1/upload-1/attempt-1/segments/owner_mic-000000.transcript.json",
    };
    mockUpload.segments = [processedSegment];
    mockUploadedObjects.set(
      processedSegment.transcriptS3Key,
      JSON.stringify({
        generatedAt: "2026-01-06T18:00:00.000Z",
        uploadId: "upload-1",
        segmentKey: processedSegment.segmentKey,
        sourceId: "owner_mic",
        sequence: 0,
        text: "cached transcript",
        segment: {
          userId: "user-1",
          username: "Me",
          displayName: "Me",
          startedAt: processedSegment.startedAt,
          text: "cached transcript",
          source: "desktop_recording",
        },
      }),
    );

    await processPersonalMediaUpload(buildDesktopJob(), "instance-1");

    expect(mockTranscribe).not.toHaveBeenCalled();
    expect(markPersonalRecordingUploadSegmentProcessing).not.toHaveBeenCalled();
    expect(fetchJsonFromS3).toHaveBeenCalledWith(
      processedSegment.transcriptS3Key,
      undefined,
    );
    expect(uploadObjectToS3).toHaveBeenCalledWith(
      "personal/user-1/upload-1/attempt-1/transcript.json",
      expect.stringContaining("cached transcript"),
      "application/json",
      { signal: undefined },
    );
  });

  it.each([
    {
      source: "desktop recording",
      build: buildDesktopJob,
      segments: () => [buildSegment(0)],
    },
    { source: "ordinary upload", build: buildJob, segments: () => [] },
  ])(
    "records an empty $source without generating notes",
    async ({ build, segments }) => {
      mockUpload.segments = segments();
      mockTranscribe.mockResolvedValue({ text: "   " });

      await processPersonalMediaUpload(build(), "instance-1");

      expectEmptyUploadWithoutNotes(writeMeetingHistoryService);
    },
  );

  it("salvages cached text on the last attempt and leaves the failed segment failed", async () => {
    seedCachedAndPendingSegments("cached.json", "cached transcript");
    mockTranscribe.mockRejectedValue(new Error("provider failed"));

    await processPersonalMediaUpload(
      { ...buildDesktopJob(), attempts: 3 },
      "instance-1",
    );

    expect(mockTranscribe).toHaveBeenCalledTimes(1);
    expect(mockUpload.segments).toEqual([
      expect.objectContaining({ status: "processed" }),
      expect.objectContaining({ status: "failed" }),
    ]);
    expect(writeMeetingHistoryService).toHaveBeenLastCalledWith(
      expect.objectContaining({
        notes: "Generated notes",
        processing: {
          transcription: "partial",
          notes: "generated",
          summary: "generated",
        },
      }),
    );
    expect(updateClaimedPersonalMediaUploadJobRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ processedSegmentCount: 1, status: "complete" }),
      "instance-1",
    );
  });

  it("requeues a provider failure before the last attempt", async () => {
    mockUpload.segments = [buildSegment(0)];
    mockTranscribe.mockRejectedValue(new Error("provider failed"));

    await processPersonalMediaUpload(
      { ...buildDesktopJob(), attempts: 2 },
      "instance-1",
    );

    expect(writeMeetingHistoryService).not.toHaveBeenCalled();
    expect(updateClaimedPersonalMediaUploadJobRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "queued", retryable: true }),
      "instance-1",
    );
  });

  it("records terminal failure when every final-attempt chunk fails", async () => {
    mockUpload.segments = [buildSegment(0)];
    mockTranscribe.mockRejectedValue(new Error("provider failed"));

    await processPersonalMediaUpload(
      { ...buildDesktopJob(), attempts: 3 },
      "instance-1",
    );

    expect(writeMeetingHistoryService).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: "complete",
        processing: {
          transcription: "failed",
          notes: "skipped",
          summary: "skipped",
        },
      }),
    );
    expect(updateClaimedPersonalMediaUploadJobRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "failed", retryable: false }),
      "instance-1",
    );
  });

  it("treats mixed empty and failed chunks as terminal failure", async () => {
    mockUpload.segments = [buildSegment(0), buildSegment(1)];
    mockTranscribe
      .mockResolvedValueOnce({ text: "   " })
      .mockRejectedValueOnce(new Error("provider failed"));

    await processPersonalMediaUpload(
      { ...buildDesktopJob(), attempts: 3 },
      "instance-1",
    );

    expect(writeMeetingHistoryService).toHaveBeenLastCalledWith(
      expect.objectContaining({
        processing: expect.objectContaining({ transcription: "failed" }),
      }),
    );
    expect(mockUpload.segments).toEqual([
      expect.objectContaining({ status: "processed" }),
      expect.objectContaining({ status: "failed" }),
    ]);
    expect(recordPersonalUploadTerminal).toHaveBeenLastCalledWith(
      "upload-1",
      expect.objectContaining({
        failedChunks: 1,
        processedSegmentCount: 1,
        segmentCount: 2,
        jobStatus: "failed",
        processing: expect.objectContaining({ transcription: "failed" }),
      }),
    );
  });

  it("does not convert an ordinary final-attempt provider failure to empty", async () => {
    mockTranscribe.mockRejectedValue(new Error("provider failed"));

    await processPersonalMediaUpload(
      { ...buildJob(), attempts: 3 },
      "instance-1",
    );

    expect(writeMeetingHistoryService).toHaveBeenLastCalledWith(
      expect.objectContaining({
        processing: expect.objectContaining({ transcription: "failed" }),
      }),
    );
    expect(mockCreateResponse).not.toHaveBeenCalled();
  });

  it("excludes the failure placeholder from an ordinary upload", async () => {
    mockTranscribe.mockResolvedValue({
      text: TRANSCRIPTION_FAILURE_PLACEHOLDER,
    });

    await processPersonalMediaUpload(buildJob(), "instance-1");

    expect(mockCreateResponse).not.toHaveBeenCalled();
    expect(writeMeetingHistoryService).toHaveBeenLastCalledWith(
      expect.objectContaining({
        notes: "",
        processing: expect.objectContaining({ transcription: "empty" }),
      }),
    );
  });

  it("excludes a cached failure placeholder and keeps failed audio in the artifact", async () => {
    seedCachedAndPendingSegments(
      "cached-placeholder.json",
      TRANSCRIPTION_FAILURE_PLACEHOLDER,
    );
    mockTranscribe.mockRejectedValue(new Error("private request body"));

    await processPersonalMediaUpload(
      { ...buildDesktopJob(), attempts: 3 },
      "instance-1",
    );

    expect(mockCreateResponse).not.toHaveBeenCalled();
    const uploadedKeys = jest
      .mocked(uploadObjectToS3)
      .mock.calls.map(([key]) => key);
    expect(uploadedKeys).not.toContainEqual(
      expect.stringContaining("owner_mic-000001.transcript.json"),
    );
    expect(mockUpload.segments[1]).toEqual(
      expect.objectContaining({ status: "failed" }),
    );
    expect(mockConcatLists.join("\n")).toContain("segment-000000");
    expect(mockConcatLists.join("\n")).toContain("segment-000001");
  });

  it("sanitizes caught provider observations", async () => {
    const providerError = Object.assign(new Error("private request body"), {
      code: "private provider code content",
      status: 429,
    });
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    mockTranscribe.mockRejectedValue(providerError);

    await processPersonalMediaUpload(
      { ...buildJob(), attempts: 3 },
      "instance-1",
    );

    expect(errorSpy).toHaveBeenCalledWith(
      "Personal upload transcription provider failed",
      { errorClass: "Error", code: undefined, status: 429 },
    );
    expect(errorSpy.mock.calls.flat().join(" ")).not.toContain(
      "private request body",
    );
    errorSpy.mockRestore();
  });

  it("retains partial failed chunk counts when notes generation later fails", async () => {
    seedCachedAndPendingSegments("cached-partial.json", "cached transcript");
    mockTranscribe.mockRejectedValue(new Error("provider failed"));
    mockCreateResponse.mockRejectedValueOnce(new Error("notes failed"));

    await processPersonalMediaUpload(
      { ...buildDesktopJob(), attempts: 3 },
      "instance-1",
    );

    expect(recordPersonalUploadTerminal).toHaveBeenLastCalledWith(
      "upload-1",
      expect.objectContaining({
        failedChunks: 1,
        jobStatus: "failed",
        processing: {
          transcription: "partial",
          notes: "failed",
          summary: "skipped",
        },
      }),
    );
  });

  // Source-level diarization behaviour is covered in
  // personalRecordingDiarizedSource.test.ts; these check the whole pipeline.
  describe("desktop diarization", () => {
    const runDesktopJob = async (
      diarization: () => Promise<DiarizationResult>,
    ) => {
      mockIsDesktopDiarizationEnabled.mockResolvedValue(true);
      mockRequestDiarization.mockImplementation(diarization);
      mockUpload.segments = buildMicAndSystemSegments();
      await processPersonalMediaUpload(
        buildDesktopJobWithSystemSource(),
        "instance-1",
      );
      const transcript = readUploadedTranscript();
      return {
        text: transcript.text,
        speakers: transcript.segments.map((s) => [s.userId, s.displayName]),
      };
    };
    const expectRoster = (participantRoster: string) =>
      expect(getLangfuseChatPrompt).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: expect.objectContaining({
            participantRoster,
            attendees: "Uploader",
          }),
        }),
      );

    test("flag on: system audio becomes speaker turns, only mic segments are transcribed, and notes get the speaker roster", async () => {
      const transcript = await runDesktopJob(async () =>
        twoSpeakerDiarizationResult(),
      );
      expect(transcript.speakers).toEqual([
        ["user-1", "Me"],
        ["system:upload-1:speaker-1", "Speaker 1"],
        ["user-1", "Me"],
        ["system:upload-1:speaker-2", "Speaker 2"],
      ]);
      expect(transcript.text).toContain("[Speaker 1 @ ");
      expect(mockTranscribe).toHaveBeenCalledTimes(2);
      expect(mockUpload.segments.every((s) => s.status === "processed")).toBe(
        true,
      );
      expectRoster(DIARIZED_PARTICIPANT_ROSTER);
    });

    test("a Deepgram failure falls back to System/Other with today's roster and the job completes", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const transcript = await runDesktopJob(async () => {
        throw new DeepgramRequestError({ providerStatus: 503 });
      });
      errorSpy.mockRestore();
      expect(transcript.speakers).toContainEqual([
        "system:upload-1",
        "System/Other",
      ]);
      expect(mockTranscribe).toHaveBeenCalledTimes(4);
      expect(
        jest
          .mocked(updateClaimedPersonalMediaUploadJobRecord)
          .mock.calls.at(-1)?.[0].status,
      ).toBe("complete");
      expectRoster(
        "Uploaded personal media. Speaker identities may be unknown.",
      );
    });
  });
});
