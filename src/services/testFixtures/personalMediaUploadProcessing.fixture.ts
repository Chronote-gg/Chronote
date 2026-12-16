import { expectNoSpeechComparisonMetrics } from "../../testSupport/speechComparisonMetrics";
import { metricsRegistry } from "../../metrics";
import { jest } from "@jest/globals";
import {
  installPersonalMediaUploadServiceFake,
  mockCreateResponse,
  mockGenerateSummaries,
  mockTranscribe,
  resetModelMocks,
} from "../../testSupport/personalMediaUploadPipelineMocks";
import {
  mockIsDesktopDiarizationEnabled,
  mockRequestDiarization,
} from "../../testSupport/deepgramDiarizationMock";
import type {
  PersonalMediaUploadJobRecord,
  PersonalRecordingSegmentRecord,
} from "../../types/db";
import {
  getMeetingHistoryService,
  writeMeetingHistoryService,
} from "../meetingHistoryService";
import {
  listPersonalRecordingUploadSegments,
  markPersonalRecordingUploadSegmentProcessed,
  markPersonalRecordingUploadSegmentFailed,
  markPersonalRecordingUploadSegmentProcessing,
  updateClaimedPersonalMediaUploadJobProgress,
  updateClaimedPersonalMediaUploadJobRecord,
} from "../personalMediaUploadService";
import { ensureTempBaseDir } from "../tempFileService";
import { buildJob } from "../../testSupport/personalMediaUploadFixtures";
import type { PersonalMediaUploadRepository } from "../../repositories/personalMediaUploadRepository";

type UploadPipelineState = {
  segments: PersonalRecordingSegmentRecord[];
  workerJob?: PersonalMediaUploadJobRecord;
  canonicalCompletion: boolean;
  holdConversion: boolean;
  conversionEnd?: () => void;
};

export const mockUpload: UploadPipelineState = {
  segments: [],
  canonicalCompletion: false,
  holdConversion: false,
};
const mockWorkerClaim = jest.fn<PersonalMediaUploadRepository["claim"]>();
export const mockWorkerRenew = jest.fn<
  PersonalMediaUploadRepository["renewClaim"]
>(async () => mockUpload.workerJob?.status === "processing");
export const mockUploadedObjects = new Map<string, string | Buffer>();
export const mockConcatLists: string[] = [];
export const mockConversionKill = jest.fn();

jest.mock("../../observability/personalUploadTrace", () => ({
  withPersonalUploadProcessingTrace: (
    _job: unknown,
    run: () => Promise<void>,
  ) => run(),
  recordPersonalUploadTerminal: jest.fn(),
}));

jest.mock("../deepgramDiarizationService", () =>
  jest
    .requireActual<typeof import("../../testSupport/deepgramDiarizationMock")>(
      "../../testSupport/deepgramDiarizationMock",
    )
    .deepgramDiarizationModuleMock(),
);
jest.mock("fluent-ffmpeg", () => {
  const { createPersonalUploadFfmpegFake } = jest.requireActual<
    typeof import("./personalMediaUploadFfmpeg.fixture")
  >("./personalMediaUploadFfmpeg.fixture");
  return createPersonalUploadFfmpegFake({
    getConcatLists: () => mockConcatLists,
    isHeld: () => mockUpload.holdConversion,
    captureEnd: (handler) => {
      mockUpload.conversionEnd = handler;
    },
    getKill: () => mockConversionKill,
  });
});

jest.mock("../meetingHistoryService", () => ({
  getMeetingHistoryService: jest.fn(async () => undefined),
  writeMeetingHistoryService: jest.fn(async () => undefined),
}));

jest.mock("../meetingUserIndexService", () => ({
  writeMeetingUserIndexForMeetingService: jest.fn(async () => undefined),
}));
jest.mock("../../repositories/personalMediaUploadRepository", () =>
  jest
    .requireActual<
      typeof import("../../testSupport/personalMediaUploadPipelineMocks")
    >("../../testSupport/personalMediaUploadPipelineMocks")
    .createPersonalMediaUploadRepositoryFake({
      claim: (input) => mockWorkerClaim(input),
      renewClaim: (input) => mockWorkerRenew(input),
      getJob: () => mockUpload.workerJob,
      setJob: (job) => {
        mockUpload.workerJob = job;
      },
      isCanonicalCompletion: () => mockUpload.canonicalCompletion,
      writeHistory: (history) => writeMeetingHistoryService(history),
      saveTerminal: (job, instanceId) =>
        updateClaimedPersonalMediaUploadJobRecord(job, instanceId),
    }),
);
jest.mock("../personalMediaUploadService", () =>
  jest
    .requireActual<
      typeof import("../../testSupport/personalMediaUploadPipelineMocks")
    >("../../testSupport/personalMediaUploadPipelineMocks")
    .personalMediaUploadServiceModuleMock(),
);
jest.mock("../storageService", () =>
  jest
    .requireActual<
      typeof import("../../testSupport/personalMediaUploadPipelineMocks")
    >("../../testSupport/personalMediaUploadPipelineMocks")
    .createStorageServiceFake(() => mockUploadedObjects),
);

jest.mock("../tempFileService", () => ({ ensureTempBaseDir: jest.fn() }));

jest.mock("../openaiClient", () => ({
  createOpenAIClient: jest.fn(() => ({
    audio: { transcriptions: { create: mockTranscribe } },
    responses: { create: mockCreateResponse },
  })),
}));

jest.mock("../modelChoiceService", () => ({
  resolveGlobalModel: jest.fn(async () => "mock-model"),
  resolveGlobalTextModel: jest.fn(async () => ({ model: "mock-model" })),
}));

jest.mock("../openaiModelParams", () => ({
  resolveChatParamsForRole: jest.fn(() => ({})),
}));

jest.mock("../langfusePromptService", () => ({
  getLangfuseChatPrompt: jest.fn(async () => ({
    messages: [{ role: "user", content: "notes" }],
    langfusePrompt: undefined,
  })),
}));

jest.mock("../meetingSummaryService", () => ({
  generateMeetingSummaries: () => mockGenerateSummaries(),
}));

jest.mock("../meetingNameService", () => ({
  resolveMeetingNameFromSummary: jest.fn(async () => "Meeting name"),
}));

jest.mock("../notionAutomationService", () => ({
  maybeAutoExportCompletedMeeting: jest.fn(async () => undefined),
}));

expectNoSpeechComparisonMetrics(metricsRegistry);

export function installPersonalUploadPipeline(suite: string) {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUploadedObjects.clear();
    mockRequestDiarization.mockReset();
    mockIsDesktopDiarizationEnabled.mockResolvedValue(false);
    mockConcatLists.length = 0;
    mockUpload.segments = [];
    mockUpload.workerJob = undefined;
    mockUpload.canonicalCompletion = false;
    mockUpload.holdConversion = false;
    mockUpload.conversionEnd = undefined;
    // Each suite uses the same synthetic job ID, so isolate the work directories.
    jest
      .mocked(ensureTempBaseDir)
      .mockResolvedValue(`tmp/personal-upload-tests/${suite}`);
    resetModelMocks();
    jest.mocked(getMeetingHistoryService).mockResolvedValue(undefined);
    installPersonalMediaUploadServiceFake(
      {
        list: listPersonalRecordingUploadSegments,
        markProcessing: markPersonalRecordingUploadSegmentProcessing,
        markProcessed: markPersonalRecordingUploadSegmentProcessed,
        markFailed: markPersonalRecordingUploadSegmentFailed,
        updateProgress: updateClaimedPersonalMediaUploadJobProgress,
        updateRecord: updateClaimedPersonalMediaUploadJobRecord,
      },
      {
        get: () => mockUpload.segments,
        set: (segments) => {
          mockUpload.segments = segments;
        },
      },
    );
  });
}

export function claimNextPersonalUpload() {
  mockWorkerClaim.mockImplementationOnce(async (input) => {
    mockUpload.workerJob = {
      ...buildJob(),
      status: "processing",
      processingClaimId: input.claimId,
      processingOwnerInstanceId: input.instanceId,
    };
    return mockUpload.workerJob;
  });
}
