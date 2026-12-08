import { writeClaimedPersonalHistory } from "./personalMediaClaimedHistory";
import { buildPersonalMeetingGuildId } from "../utils/meetingOwnership";
import { requireUnpausedPersonalMediaUpload } from "./personalMediaUploadStatusService";
import {
  buildJobMeetingKey,
  buildPersonalUploadParticipants,
  PERSONAL_UPLOAD_CHANNEL_ID,
} from "./personalUploadMeetingIdentity";
import {
  quoteFfmpegConcatPath,
  runFfmpegCommand,
} from "../audio/ffmpegLifecycle";
import { withTranscriptionInput } from "./transcriptionInput";
import {
  DeepgramRequestError,
  isDesktopDiarizationEnabled,
} from "./deepgramDiarizationService";
import {
  isDiarizedSpeakerId,
  logDiarizationFailure,
  processDiarizedRecordingSource,
} from "./personalRecordingDiarizedSource";
import { assertNotionOutcomeKnown } from "./notionOperationLifetime";
import { promises as fs } from "node:fs";
import path from "node:path";
import ffmpeg from "fluent-ffmpeg";
import type { TranscriptionCreateParamsNonStreaming } from "openai/resources/audio";
import type {
  MeetingHistory,
  PersonalMediaUploadJobRecord,
  PersonalRecordingSourceRecord,
  PersonalRecordingSegmentRecord,
} from "../types/db";
import type { TranscriptSegment } from "../types/transcript";
import { MEETING_STATUS } from "../types/meetingLifecycle";
import type { MeetingProcessingOutcome } from "../types/meetingProcessing";
import { classifyUploadTranscription } from "../utils/meetingProcessing";
import {
  PERSONAL_MEDIA_UPLOAD_MAX_PROCESSING_ATTEMPTS,
  PERSONAL_UPLOAD_TRANSCRIPTION_CHUNK_SECONDS,
  TRANSCRIPTION_FAILURE_PLACEHOLDER,
} from "../constants";
import { getMeetingHistoryService } from "./meetingHistoryService";
import { personalMediaClaimForJob } from "../db";
import {
  downloadObjectToFile,
  fetchJsonFromS3,
  uploadObjectToS3,
} from "./storageService";
import { ensureTempBaseDir } from "./tempFileService";
import { createOpenAIClient } from "./openaiClient";
import { generateOpenAINotes } from "./openaiTextService";
import { getModelChoice } from "./modelFactory";
import { resolveChatParamsForRole } from "./openaiModelParams";
import { getLangfuseChatPrompt } from "./langfusePromptService";
import { NO_ROLES_AVAILABLE_TEXT } from "./notesPromptService";
import { stripUnknownMentions } from "../utils/mentionSanitizer";
import { config } from "./configService";
import {
  generateMeetingSummaries,
  type MeetingSummaries,
} from "./meetingSummaryService";
import { resolveMeetingNameFromSummary } from "./meetingNameService";
import { maybeAutoExportCompletedMeeting } from "./notionAutomationService";
import {
  listPersonalRecordingUploadSegments,
  markPersonalRecordingUploadSegmentFailed,
  markPersonalRecordingUploadSegmentProcessed,
  markPersonalRecordingUploadSegmentProcessing,
  markPersonalRecordingUploadSegmentsFailed,
  updateClaimedPersonalMediaUploadJobProgress,
  updateClaimedPersonalMediaUploadJobRecord,
} from "./personalMediaUploadService";
import {
  recordPersonalUploadTerminal,
  withPersonalUploadProcessingTrace,
  type PersonalUploadTerminalFacts,
} from "../observability/personalUploadTrace";

const PERSONAL_UPLOAD_CHANNEL_NAME = "Uploaded media";
const PERSONAL_UPLOAD_SERVER_NAME = "Personal";
const processingSignals = new WeakMap<
  PersonalMediaUploadJobRecord,
  AbortSignal
>();
const assertPersonalProcessingActive = (job: PersonalMediaUploadJobRecord) =>
  processingSignals.get(job)?.throwIfAborted();

type PersonalUploadMeetingIdentity = ReturnType<typeof buildJobMeetingKey>;

type PersonalUploadProcessingResult = {
  audioS3Key?: string;
  durationSeconds: number;
  failedChunks: number;
  meetingName?: string;
  notes: string;
  processing: MeetingProcessingOutcome;
  processedSegmentCount?: number;
  segmentCount?: number;
  summaries: MeetingSummaries;
  transcriptS3Key?: string;
  uploadedSegmentCount?: number;
};

type PersonalUploadTranscriptArtifact = {
  segments: TranscriptSegment[];
  text: string;
};

type ProcessedPersonalRecordingSource = {
  audioPath: string;
  durationSeconds: number;
  failedChunks: number;
  segments: TranscriptSegment[];
};

type PersonalTranscriptionResult = {
  text: string;
  failedChunks: number;
};

class PersonalUploadProcessingError extends Error {
  constructor(
    cause: unknown,
    readonly processing: MeetingProcessingOutcome,
    readonly failedChunks = 0,
  ) {
    super(cause instanceof Error ? cause.message : "Processing failed.", {
      cause,
    });
  }
}

const normalizeTranscriptionText = (text: string) => {
  const trimmed = text.trim();
  return trimmed === TRANSCRIPTION_FAILURE_PLACEHOLDER ? "" : trimmed;
};

const buildProviderFailureObservation = (error: unknown) => {
  if (!error || typeof error !== "object") return {};
  const providerError = error as {
    name?: unknown;
    code?: unknown;
    status?: unknown;
  };
  return {
    errorClass:
      typeof providerError.name === "string"
        ? providerError.name.slice(0, 80)
        : undefined,
    code:
      typeof providerError.code === "number" ? providerError.code : undefined,
    status:
      typeof providerError.status === "number"
        ? providerError.status
        : undefined,
  };
};

type PersonalRecordingSegmentTranscriptArtifact = {
  generatedAt: string;
  uploadId: string;
  segmentKey: string;
  sourceId: string;
  sequence: number;
  segment: TranscriptSegment;
  text: string;
};

export const runFfmpeg = (
  inputPath: string,
  outputPath: string,
  signal?: AbortSignal,
) =>
  runFfmpegCommand(
    ffmpeg(inputPath)
      .noVideo()
      .audioCodec("libmp3lame")
      .audioBitrate("64k")
      .audioChannels(1)
      .audioFrequency(16_000)
      .output(outputPath),
    signal,
  );

const mixAudioFiles = async (
  inputPaths: string[],
  outputPath: string,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  if (inputPaths.length === 0)
    throw new Error("No audio files were available to mix.");
  if (inputPaths.length === 1) {
    await fs.copyFile(inputPaths[0], outputPath);
    signal?.throwIfAborted();
    return;
  }
  let command = ffmpeg();
  for (const inputPath of inputPaths) command = command.input(inputPath);
  await runFfmpegCommand(
    command
      .complexFilter([
        `amix=inputs=${inputPaths.length}:duration=longest:dropout_transition=0`,
      ])
      .audioCodec("libmp3lame")
      .audioBitrate("64k")
      .audioChannels(1)
      .audioFrequency(16_000)
      .output(outputPath),
    signal,
  );
};

const probeMediaDurationSeconds = (filePath: string, signal?: AbortSignal) =>
  new Promise<number>((resolve, reject) => {
    signal?.throwIfAborted();
    ffmpeg.ffprobe(filePath, (error, metadata) => {
      if (error) {
        reject(error);
        return;
      }
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      resolve(Math.max(0, metadata.format.duration ?? 0));
    });
  });

const splitAudioFile = async (
  inputPath: string,
  outputDir: string,
  signal?: AbortSignal,
) => {
  const pattern = path.join(outputDir, "chunk-%03d.mp3");
  await runFfmpegCommand(
    ffmpeg(inputPath)
      .outputOptions([
        "-f",
        "segment",
        "-segment_time",
        String(PERSONAL_UPLOAD_TRANSCRIPTION_CHUNK_SECONDS),
        "-reset_timestamps",
        "1",
      ])
      .output(pattern),
    signal,
  );
  const chunkNames = (await fs.readdir(outputDir))
    .filter((name) => /^chunk-\d+\.mp3$/.test(name))
    .sort();
  return chunkNames.map((name) => path.join(outputDir, name));
};

export const resolveTranscriptionInputs = async (
  audioPath: string,
  workDir: string,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  const chunkDir = path.join(workDir, "chunks");
  await fs.mkdir(chunkDir, { recursive: true });
  const chunks = await splitAudioFile(audioPath, chunkDir, signal);
  if (chunks.length === 0) {
    throw new Error("Normalized audio could not be split for transcription.");
  }
  return chunks;
};

const transcribeAudioFile = async (filePath: string, signal?: AbortSignal) => {
  signal?.throwIfAborted();
  const modelChoice = getModelChoice("transcription");
  const openAIClient = createOpenAIClient({
    traceName: "personal-media-upload-transcription",
    generationName: "personal-media-upload-transcription",
    tags: ["feature:personal_upload", "feature:transcription"],
  });
  return withTranscriptionInput(filePath, async (input) => {
    const request: TranscriptionCreateParamsNonStreaming<"json"> = {
      file: input,
      model: modelChoice.model,
      temperature: 0,
      response_format: "json",
    };
    const transcription = await openAIClient.audio.transcriptions.create(
      request,
      signal ? { signal } : undefined,
    );
    signal?.throwIfAborted();
    return transcription.text ?? "";
  });
};

export const transcribeAudioFiles = async (
  filePaths: string[],
  acceptPartial: boolean,
  signal?: AbortSignal,
): Promise<PersonalTranscriptionResult> => {
  const chunks: string[] = [];
  let failedChunks = 0;
  for (const filePath of filePaths) {
    let transcript: string;
    try {
      transcript = await transcribeAudioFile(filePath, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (!acceptPartial) throw error;
      failedChunks += 1;
      console.error(
        "Personal upload transcription provider failed",
        buildProviderFailureObservation(error),
      );
      continue;
    }
    const usableText = normalizeTranscriptionText(transcript);
    if (usableText) chunks.push(usableText);
  }
  return { text: chunks.join("\n\n"), failedChunks };
};

const acceptsPartialTranscription = (job: PersonalMediaUploadJobRecord) =>
  (job.attempts ?? 1) >= PERSONAL_MEDIA_UPLOAD_MAX_PROCESSING_ATTEMPTS;

const formatTranscriptLine = (segment: TranscriptSegment) =>
  `[${segment.displayName ?? segment.username ?? segment.userId} @ ${new Date(
    segment.startedAt,
  ).toLocaleString()}]: ${segment.text ?? ""}`;

const buildTranscriptArtifactFromSegments = (
  segments: TranscriptSegment[],
): PersonalUploadTranscriptArtifact => ({
  segments,
  text: segments
    .filter((segment) => segment.text?.trim())
    .map(formatTranscriptLine)
    .join("\n"),
});

const generateNotesForTranscript = async (
  job: PersonalMediaUploadJobRecord,
  transcript: string,
  diarized?: boolean,
) => {
  if (!transcript.trim()) return "";
  const notes = await generatePersonalUploadNotes({
    transcript,
    title: job.title,
    diarized,
    signal: processingSignals.get(job),
  });
  if (!notes.trim())
    throw new Error("Notes generation returned no usable content.");
  return notes;
};

const generateSummariesForNotes = async (
  job: PersonalMediaUploadJobRecord,
  notes: string,
) => {
  if (!notes) return {};
  return generateMeetingSummaries({
    signal: processingSignals.get(job),
    guildId: job.meetingGuildId,
    notes,
    serverName: PERSONAL_UPLOAD_SERVER_NAME,
    channelName: PERSONAL_UPLOAD_CHANNEL_NAME,
    tags: job.tags,
    now: new Date(job.createdAt),
    meetingId: job.meetingId,
  });
};

const getSummaryOutcome = (
  notes: string,
  summaries: MeetingSummaries,
): MeetingProcessingOutcome["summary"] => {
  if (!notes) return "skipped";
  return summaries.summarySentence?.trim() || summaries.summaryLabel?.trim()
    ? "generated"
    : "failed";
};

const resolvePersonalUploadMeetingName = async (
  job: PersonalMediaUploadJobRecord,
  summaries: MeetingSummaries,
) =>
  job.title ||
  (await resolveMeetingNameFromSummary({
    guildId: job.meetingGuildId ?? buildPersonalMeetingGuildId(job.ownerUserId),
    meetingId: job.meetingId ?? job.uploadId,
    summaryLabel: summaries.summaryLabel,
  }));

const buildTranscriptArtifact = (
  job: PersonalMediaUploadJobRecord,
  transcript: PersonalUploadTranscriptArtifact,
) =>
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      uploadId: job.uploadId,
      mediaKind: job.mediaKind,
      segments: transcript.segments,
      text: transcript.text,
    },
    null,
    2,
  );

const uploadPersonalUploadArtifacts = async (
  job: PersonalMediaUploadJobRecord,
  audioPath: string,
  transcript: PersonalUploadTranscriptArtifact,
) => {
  const folder = personalArtifactPrefix(job);
  const audio = await fs.readFile(audioPath);
  assertPersonalProcessingActive(job);
  const audioS3Key = await uploadObjectToS3(
    `${folder}audio.mp3`,
    audio,
    "audio/mpeg",
    { signal: processingSignals.get(job) },
  );
  assertPersonalProcessingActive(job);
  const transcriptS3Key = await uploadObjectToS3(
    `${folder}transcript.json`,
    buildTranscriptArtifact(job, transcript),
    "application/json",
    { signal: processingSignals.get(job) },
  );
  return { audioS3Key, transcriptS3Key };
};

const buildRecordingSegmentTranscriptKey = (
  job: PersonalMediaUploadJobRecord,
  segment: PersonalRecordingSegmentRecord,
) =>
  `${personalArtifactPrefix(job)}segments/${segment.sourceId}-${String(
    segment.sequence,
  ).padStart(6, "0")}.transcript.json`;

const buildRecordingSegmentTranscriptArtifact = (
  job: PersonalMediaUploadJobRecord,
  segment: PersonalRecordingSegmentRecord,
  transcriptSegment: TranscriptSegment,
): PersonalRecordingSegmentTranscriptArtifact => ({
  generatedAt: new Date().toISOString(),
  uploadId: job.uploadId,
  segmentKey: segment.segmentKey,
  sourceId: segment.sourceId,
  sequence: segment.sequence,
  segment: transcriptSegment,
  text: transcriptSegment.text ?? "",
});

const loadProcessedRecordingSegmentTranscript = async (
  segment: PersonalRecordingSegmentRecord,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  if (segment.status !== "processed" || !segment.transcriptS3Key) {
    return undefined;
  }
  const artifact =
    await fetchJsonFromS3<PersonalRecordingSegmentTranscriptArtifact>(
      segment.transcriptS3Key,
      signal,
    );
  signal?.throwIfAborted();
  return artifact?.segment
    ? {
        ...artifact.segment,
        text: normalizeTranscriptionText(artifact.segment.text ?? ""),
      }
    : undefined;
};

const sortTranscriptSegments = (segments: TranscriptSegment[]) =>
  [...segments].sort((left, right) => {
    const time = left.startedAt.localeCompare(right.startedAt);
    if (time !== 0) return time;
    return left.userId.localeCompare(right.userId);
  });

const buildSingleSourceTranscriptArtifact = (
  job: PersonalMediaUploadJobRecord,
  transcript: string,
) =>
  buildTranscriptArtifactFromSegments([
    {
      userId: job.ownerUserId,
      username: "Uploader",
      displayName: "Uploader",
      startedAt: job.createdAt,
      text: transcript,
      source: "personal_upload",
    },
  ]);

const downloadAndNormalizeMedia = async (
  job: PersonalMediaUploadJobRecord,
  workDir: string,
) => {
  const sourcePath = path.join(workDir, "source");
  const audioPath = path.join(workDir, "audio.mp3");
  const signal = processingSignals.get(job);
  const downloaded = await downloadObjectToFile(
    job.sourceS3Key,
    sourcePath,
    signal,
  );
  signal?.throwIfAborted();
  if (!downloaded) throw new Error("Uploaded media could not be downloaded.");
  const durationSeconds = Math.round(
    await probeMediaDurationSeconds(sourcePath, signal),
  );
  await runFfmpeg(sourcePath, audioPath, signal);
  return { audioPath, durationSeconds };
};

const downloadAndNormalizeRecordingSource = async (
  source: PersonalRecordingSourceRecord,
  workDir: string,
  signal?: AbortSignal,
) => {
  if (!source.sourceS3Key) {
    throw new Error("Desktop recording source is missing an S3 object key.");
  }
  const sourceDir = path.join(workDir, source.sourceId);
  await fs.mkdir(sourceDir, { recursive: true });
  const sourcePath = path.join(sourceDir, "source");
  const audioPath = path.join(sourceDir, "audio.mp3");
  const downloaded = await downloadObjectToFile(
    source.sourceS3Key,
    sourcePath,
    signal,
  );
  signal?.throwIfAborted();
  if (!downloaded) throw new Error("Uploaded media could not be downloaded.");
  const durationSeconds = Math.round(
    await probeMediaDurationSeconds(sourcePath, signal),
  );
  await runFfmpeg(sourcePath, audioPath, signal);
  return { audioPath, durationSeconds };
};

const concatAudioFiles = async (
  inputPaths: string[],
  outputPath: string,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  if (inputPaths.length === 0) {
    throw new Error("No recording segments were available to assemble.");
  }
  if (inputPaths.length === 1) {
    await fs.copyFile(inputPaths[0], outputPath);
    return;
  }
  const listPath = `${outputPath}.txt`;
  await fs.writeFile(
    listPath,
    inputPaths
      .map((inputPath) => `file '${quoteFfmpegConcatPath(inputPath)}'`)
      .join("\n"),
  );
  await runFfmpegCommand(
    ffmpeg()
      .input(listPath)
      .inputOptions(["-f", "concat", "-safe", "0"])
      .outputOptions(["-c", "copy"])
      .output(outputPath),
    signal,
  );
};

const downloadAndNormalizeRecordingSegment = async (
  segment: PersonalRecordingSegmentRecord,
  sourceDir: string,
  signal?: AbortSignal,
) => {
  const segmentDir = path.join(
    sourceDir,
    `segment-${String(segment.sequence).padStart(6, "0")}`,
  );
  await fs.mkdir(segmentDir, { recursive: true });
  const sourcePath = path.join(segmentDir, "source");
  const audioPath = path.join(segmentDir, "audio.mp3");
  const downloaded = await downloadObjectToFile(
    segment.sourceS3Key,
    sourcePath,
    signal,
  );
  signal?.throwIfAborted();
  if (!downloaded) {
    throw new Error("Uploaded recording segment could not be downloaded.");
  }
  await runFfmpeg(sourcePath, audioPath, signal);
  return {
    audioPath,
    durationSeconds: Math.round(segment.durationMillis / 1000),
  };
};

const buildRecordingSegment = (input: {
  job: PersonalMediaUploadJobRecord;
  source: PersonalRecordingSourceRecord;
  transcript: string;
  startedAt?: string;
}): TranscriptSegment => ({
  userId:
    input.source.kind === "owner_mic"
      ? input.job.ownerUserId
      : `system:${input.job.uploadId}`,
  username: input.source.label,
  displayName: input.source.label,
  startedAt: input.startedAt ?? input.job.createdAt,
  text: input.transcript,
  source: "desktop_recording",
});

const summarizeRecordingSegmentProgress = (
  segments: PersonalRecordingSegmentRecord[],
) => ({
  segmentCount: segments.length,
  uploadedSegmentCount: segments.filter((segment) =>
    ["uploaded", "submitted", "processing", "processed", "failed"].includes(
      segment.status,
    ),
  ).length,
  processedSegmentCount: segments.filter(
    (segment) => segment.status === "processed",
  ).length,
});

const updatePersonalRecordingProcessingProgress = async (
  job: PersonalMediaUploadJobRecord,
  instanceId: string,
) => {
  const segments = await listPersonalRecordingUploadSegments(job.uploadId);
  assertPersonalProcessingActive(job);
  Object.assign(job, summarizeRecordingSegmentProgress(segments));
  const updated = await updateClaimedPersonalMediaUploadJobProgress({
    ...personalMediaClaimForJob(job, instanceId),
    ...summarizeRecordingSegmentProgress(segments),
    updatedAt: new Date().toISOString(),
  });
  if (!updated) throw new Error("Personal processing claim lost");
  return segments;
};

const processPersonalRecordingSource = async (
  job: PersonalMediaUploadJobRecord,
  source: PersonalRecordingSourceRecord,
  workDir: string,
): Promise<ProcessedPersonalRecordingSource> => {
  const { audioPath, durationSeconds } =
    await downloadAndNormalizeRecordingSource(
      source,
      workDir,
      processingSignals.get(job),
    );
  const transcriptionInputs = await resolveTranscriptionInputs(
    audioPath,
    path.dirname(audioPath),
    processingSignals.get(job),
  );
  const transcription = await transcribeAudioFiles(
    transcriptionInputs,
    acceptsPartialTranscription(job),
    processingSignals.get(job),
  );
  return {
    audioPath,
    durationSeconds,
    failedChunks: transcription.failedChunks,
    segments: [
      buildRecordingSegment({ job, source, transcript: transcription.text }),
    ],
  };
};

const processPersonalRecordingSegment = async (
  job: PersonalMediaUploadJobRecord,
  source: PersonalRecordingSourceRecord,
  segment: PersonalRecordingSegmentRecord,
  sourceDir: string,
  instanceId: string,
) => {
  const { audioPath, durationSeconds } =
    await downloadAndNormalizeRecordingSegment(
      segment,
      sourceDir,
      processingSignals.get(job),
    );
  const cachedTranscript = await loadProcessedRecordingSegmentTranscript(
    segment,
    processingSignals.get(job),
  );
  if (cachedTranscript) {
    return {
      audioPath,
      durationSeconds,
      failedChunks: 0,
      segment: cachedTranscript,
    };
  }

  let processingSegment = segment;
  try {
    assertPersonalProcessingActive(job);
    processingSegment = await markPersonalRecordingUploadSegmentProcessing(
      segment,
      personalMediaClaimForJob(job, instanceId),
    );
    const transcriptionInputs = await resolveTranscriptionInputs(
      audioPath,
      path.dirname(audioPath),
      processingSignals.get(job),
    );
    const transcription = await transcribeAudioFiles(
      transcriptionInputs,
      acceptsPartialTranscription(job),
      processingSignals.get(job),
    );
    const transcriptSegment = buildRecordingSegment({
      job,
      source,
      transcript: transcription.text,
      startedAt: segment.startedAt,
    });
    if (transcription.failedChunks > 0) {
      assertPersonalProcessingActive(job);
      await markPersonalRecordingUploadSegmentFailed(
        processingSegment,
        new Error("One or more transcription chunks failed."),
        personalMediaClaimForJob(job, instanceId),
      );
      return {
        audioPath,
        durationSeconds,
        failedChunks: transcription.failedChunks,
        segment: transcriptSegment,
      };
    }
    assertPersonalProcessingActive(job);
    const transcriptArtifact = buildRecordingSegmentTranscriptArtifact(
      job,
      segment,
      transcriptSegment,
    );
    const transcriptS3Key = await uploadObjectToS3(
      buildRecordingSegmentTranscriptKey(job, segment),
      JSON.stringify(transcriptArtifact, null, 2),
      "application/json",
      { signal: processingSignals.get(job) },
    );
    assertPersonalProcessingActive(job);
    await markPersonalRecordingUploadSegmentProcessed(
      processingSegment,
      {
        transcriptS3Key,
      },
      personalMediaClaimForJob(job, instanceId),
    );
    return {
      audioPath,
      durationSeconds,
      failedChunks: 0,
      segment: transcriptSegment,
    };
  } catch (error) {
    assertPersonalProcessingActive(job);
    await markPersonalRecordingUploadSegmentFailed(
      processingSegment,
      error,
      personalMediaClaimForJob(job, instanceId),
    );
    throw error;
  }
};

const processPersonalRecordingSegmentSource = async (
  job: PersonalMediaUploadJobRecord,
  source: PersonalRecordingSourceRecord,
  segments: PersonalRecordingSegmentRecord[],
  workDir: string,
  instanceId: string,
): Promise<ProcessedPersonalRecordingSource> => {
  const sourceDir = path.join(workDir, source.sourceId);
  await fs.mkdir(sourceDir, { recursive: true });
  const signal = processingSignals.get(job);
  // The final attempt never calls the provider, so a slow or failing provider
  // cannot cost the recording its last try.
  if (
    source.kind === "system_output" &&
    !acceptsPartialTranscription(job) &&
    (await isDesktopDiarizationEnabled())
  ) {
    try {
      return await processDiarizedRecordingSource(
        { job, source, segments, sourceDir, signal },
        {
          downloadAndNormalize: downloadAndNormalizeRecordingSegment,
          concatForPlayback: concatAudioFiles,
          probeDurationSeconds: probeMediaDurationSeconds,
          updateProgress: async () => {
            await updatePersonalRecordingProcessingProgress(job, instanceId);
          },
          // A getter keeps the claim's timestamp current at each write.
          get claim() {
            return personalMediaClaimForJob(job, instanceId);
          },
        },
      );
    } catch (error) {
      signal?.throwIfAborted();
      // Deepgram is optional here, so a provider failure of any kind falls
      // back in the same attempt rather than spending the recording's retries.
      if (!(error instanceof DeepgramRequestError)) throw error;
      logDiarizationFailure(job, source, error);
    }
  }
  const processedSegments: Array<{
    audioPath: string;
    durationSeconds: number;
    failedChunks: number;
    segment: TranscriptSegment;
  }> = [];
  for (const segment of segments) {
    processedSegments.push(
      await processPersonalRecordingSegment(
        job,
        source,
        segment,
        sourceDir,
        instanceId,
      ),
    );
    await updatePersonalRecordingProcessingProgress(job, instanceId);
  }
  const audioPath = path.join(sourceDir, "audio.mp3");
  await concatAudioFiles(
    processedSegments.map((segment) => segment.audioPath),
    audioPath,
    processingSignals.get(job),
  );
  return {
    audioPath,
    durationSeconds: processedSegments.reduce(
      (sum, segment) => sum + segment.durationSeconds,
      0,
    ),
    failedChunks: processedSegments.reduce(
      (sum, segment) => sum + segment.failedChunks,
      0,
    ),
    segments: processedSegments.map((segment) => segment.segment),
  };
};

const finalizePersonalUploadContent = async (
  job: PersonalMediaUploadJobRecord,
  audioPath: string,
  transcriptArtifact: PersonalUploadTranscriptArtifact,
  transcription: MeetingProcessingOutcome["transcription"],
  failedChunks: number,
  includeSegmentProgress: boolean,
  diarized?: boolean,
): Promise<Omit<PersonalUploadProcessingResult, "durationSeconds">> => {
  const processing: MeetingProcessingOutcome = {
    transcription,
    notes: "failed",
    summary: "skipped",
  };
  try {
    const notes = await generateNotesForTranscript(
      job,
      transcriptArtifact.text,
      diarized,
    );
    processing.notes = notes ? "generated" : "skipped";
    processing.summary = notes ? "failed" : "skipped";
    const summaries = await generateSummariesForNotes(job, notes);
    processing.summary = getSummaryOutcome(notes, summaries);
    const meetingName = await resolvePersonalUploadMeetingName(job, summaries);
    const artifacts = await uploadPersonalUploadArtifacts(
      job,
      audioPath,
      transcriptArtifact,
    );
    const progress = includeSegmentProgress
      ? summarizeRecordingSegmentProgress(
          await listPersonalRecordingUploadSegments(job.uploadId),
        )
      : {};
    return {
      ...artifacts,
      ...progress,
      failedChunks,
      meetingName,
      notes,
      processing,
      summaries,
    };
  } catch (error) {
    throw new PersonalUploadProcessingError(error, processing, failedChunks);
  }
};

const processPersonalRecordingContent = async (
  job: PersonalMediaUploadJobRecord,
  workDir: string,
  instanceId: string,
): Promise<PersonalUploadProcessingResult> => {
  const sources = job.sourceManifest ?? [];
  if (sources.length === 0) {
    throw new Error("Desktop recording upload has no source manifest.");
  }

  const processedSources: ProcessedPersonalRecordingSource[] = [];
  const segments = await listPersonalRecordingUploadSegments(job.uploadId);
  Object.assign(job, summarizeRecordingSegmentProgress(segments));
  const submittedSegments = segments.filter((segment) =>
    ["submitted", "processing", "processed", "failed"].includes(segment.status),
  );
  for (const source of sources) {
    const sourceSegments = submittedSegments
      .filter((segment) => segment.sourceId === source.sourceId)
      .sort((left, right) => left.sequence - right.sequence);
    if (sourceSegments.length === 0 && !source.sourceS3Key) {
      continue;
    }
    processedSources.push(
      sourceSegments.length > 0
        ? await processPersonalRecordingSegmentSource(
            job,
            source,
            sourceSegments,
            workDir,
            instanceId,
          )
        : await processPersonalRecordingSource(job, source, workDir),
    );
  }
  if (processedSources.length === 0) {
    throw new Error("No recording segments were available to assemble.");
  }

  const audioPath = path.join(workDir, "audio.mp3");
  await mixAudioFiles(
    processedSources.map((source) => source.audioPath),
    audioPath,
    processingSignals.get(job),
  );
  const transcriptArtifact = buildTranscriptArtifactFromSegments(
    sortTranscriptSegments(
      processedSources.flatMap((source) => source.segments),
    ),
  );
  const failedChunks = processedSources.reduce(
    (sum, source) => sum + source.failedChunks,
    0,
  );
  const transcription = classifyUploadTranscription({
    usableSegments: transcriptArtifact.segments.filter((segment) =>
      Boolean(segment.text?.trim()),
    ).length,
    failedSegments: failedChunks,
    captureIncomplete: false,
  });
  if (transcription === "failed") {
    throw new PersonalUploadProcessingError(
      new Error("All transcription attempts failed."),
      { transcription: "failed", notes: "skipped", summary: "skipped" },
      failedChunks,
    );
  }
  return {
    ...(await finalizePersonalUploadContent(
      job,
      audioPath,
      transcriptArtifact,
      transcription,
      failedChunks,
      true,
      transcriptArtifact.segments.some((segment) =>
        isDiarizedSpeakerId(job, segment.userId),
      ),
    )),
    durationSeconds: Math.max(
      0,
      ...processedSources.map((source) => source.durationSeconds),
    ),
  };
};

const processPersonalMediaContent = async (
  job: PersonalMediaUploadJobRecord,
  workDir: string,
  instanceId: string,
): Promise<PersonalUploadProcessingResult> => {
  if (job.uploadOrigin === "desktop_recording" || job.sourceManifest?.length) {
    return processPersonalRecordingContent(job, workDir, instanceId);
  }

  const { audioPath, durationSeconds } = await downloadAndNormalizeMedia(
    job,
    workDir,
  );
  const transcriptionInputs = await resolveTranscriptionInputs(
    audioPath,
    workDir,
    processingSignals.get(job),
  );
  const transcriptionResult = await transcribeAudioFiles(
    transcriptionInputs,
    acceptsPartialTranscription(job),
    processingSignals.get(job),
  );
  const transcription = classifyUploadTranscription({
    usableSegments: transcriptionResult.text.trim() ? 1 : 0,
    failedSegments: transcriptionResult.failedChunks,
    captureIncomplete: false,
  });
  if (transcription === "failed") {
    throw new PersonalUploadProcessingError(
      new Error("All transcription attempts failed."),
      { transcription: "failed", notes: "skipped", summary: "skipped" },
      transcriptionResult.failedChunks,
    );
  }
  const transcriptArtifact = buildSingleSourceTranscriptArtifact(
    job,
    transcriptionResult.text,
  );
  return {
    ...(await finalizePersonalUploadContent(
      job,
      audioPath,
      transcriptArtifact,
      transcription,
      transcriptionResult.failedChunks,
      false,
    )),
    durationSeconds,
  };
};

const UPLOAD_PARTICIPANT_ROSTER =
  "Uploaded personal media. Speaker identities may be unknown.";

export const DIARIZED_PARTICIPANT_ROSTER =
  'Recorded with Chronote Desktop. "Me" is the person who made the recording. "Speaker 1", "Speaker 2" and so on are other people on the call, separated automatically by voice. A label is consistent within this recording but may sometimes be attached to the wrong person. Their names are unknown: refer to them by label and do not invent names.';

const generatePersonalUploadNotes = async (input: {
  transcript: string;
  title?: string;
  signal?: AbortSignal;
  diarized?: boolean;
}) => {
  const { messages, langfusePrompt } = await getLangfuseChatPrompt({
    name: config.langfuse.notesPromptName,
    variables: {
      formattedContext: input.title
        ? `User supplied title: ${input.title}`
        : "No extra context supplied.",
      botDisplayName: "Chronote",
      chatContextInstruction:
        "No participant chat was captured; rely on transcript and provided context.",
      chatContextBlock: "",
      participantRoster: input.diarized
        ? DIARIZED_PARTICIPANT_ROSTER
        : UPLOAD_PARTICIPANT_ROSTER,
      serverName: PERSONAL_UPLOAD_SERVER_NAME,
      serverDescription: "Personal Chronote upload.",
      voiceChannelName: PERSONAL_UPLOAD_CHANNEL_NAME,
      attendees: "Uploader",
      roles: NO_ROLES_AVAILABLE_TEXT,
      events: "",
      channelNames: PERSONAL_UPLOAD_CHANNEL_NAME,
      longStoryTargetChars: config.notes.longStoryTargetChars,
      transcript: input.transcript,
    },
  });
  const modelChoice = getModelChoice("notes");
  const chatParams = resolveChatParamsForRole({
    role: "notes",
    model: modelChoice.model,
  });
  input.signal?.throwIfAborted();
  const content = await generateOpenAINotes({
    model: modelChoice.model,
    input: messages,
    modelParams: chatParams,
    signal: input.signal,
    tracing: {
      traceName: "personal-media-upload-notes",
      generationName: "personal-media-upload-notes",
      tags: ["feature:personal_upload", "feature:notes"],
      langfusePrompt,
    },
  });
  input.signal?.throwIfAborted();
  // This prompt supplies no mention strings at all, so every allowlist is
  // empty: any mention in the output was invented, including one that happens
  // to match the uploader.
  return stripUnknownMentions(content.trim(), { userIds: [], roleIds: [] });
};

function personalArtifactPrefix(job: PersonalMediaUploadJobRecord): string {
  const attempt = job.artifactAttempts?.[String(job.attempts)];
  if (!attempt) throw new Error("Personal artifact attempt is not registered");
  return attempt.prefix;
}

async function writeClaimedHistory(
  job: PersonalMediaUploadJobRecord,
  history: MeetingHistory,
  instanceId: string,
  terminalJob?: PersonalMediaUploadJobRecord,
  onDurable?: () => void,
) {
  return writeClaimedPersonalHistory({
    job,
    history,
    instanceId,
    terminalJob,
    onDurable,
    assertActive: assertPersonalProcessingActive,
    observeFailure: buildProviderFailureObservation,
  });
}

const writeProcessingMeeting = async (
  job: PersonalMediaUploadJobRecord,
  instanceId: string,
) => {
  const identity = buildJobMeetingKey(job);
  await writeClaimedHistory(
    job,
    {
      guildId: identity.guildId,
      channelId_timestamp: identity.channelIdTimestamp,
      meetingId: identity.meetingId,
      channelId: PERSONAL_UPLOAD_CHANNEL_ID,
      timestamp: identity.timestamp,
      tags: job.tags,
      participants: buildPersonalUploadParticipants(job),
      duration: job.durationSeconds ?? 0,
      transcribeMeeting: true,
      generateNotes: true,
      ownershipScope: "personal",
      ownerUserId: job.ownerUserId,
      meetingCreatorId: job.ownerUserId,
      status: MEETING_STATUS.PROCESSING,
      meetingName: job.title,
    },
    instanceId,
  );
  return identity;
};

export async function createPersonalMediaProcessingMeeting(
  job: PersonalMediaUploadJobRecord,
  instanceId: string,
  signal?: AbortSignal,
) {
  await requireUnpausedPersonalMediaUpload(job);
  job = { ...job };
  if (signal) processingSignals.set(job, signal);
  const identity = await writeProcessingMeeting(job, instanceId);
  const next = {
    ...job,
    meetingGuildId: identity.guildId,
    meetingId: identity.meetingId,
    channelId_timestamp: identity.channelIdTimestamp,
    updatedAt: new Date().toISOString(),
  };
  assertPersonalProcessingActive(job);
  if (!(await updateClaimedPersonalMediaUploadJobRecord(next, instanceId)))
    throw new Error("Personal processing claim lost");
  return next;
}

const buildNotesHistory = (
  notes: string,
  ownerUserId: string,
  completedAt: string,
) => {
  if (!notes) return undefined;

  return [
    {
      version: 1,
      notes,
      editedBy: ownerUserId,
      editedAt: completedAt,
    },
  ];
};

const buildCompletedMeetingHistory = (
  job: PersonalMediaUploadJobRecord,
  identity: PersonalUploadMeetingIdentity,
  result: PersonalUploadProcessingResult,
  completedAt: string,
): MeetingHistory => ({
  guildId: identity.guildId,
  channelId_timestamp: identity.channelIdTimestamp,
  meetingId: identity.meetingId,
  channelId: PERSONAL_UPLOAD_CHANNEL_ID,
  timestamp: identity.timestamp,
  tags: job.tags,
  notes: result.notes,
  meetingName: result.meetingName,
  summarySentence: result.summaries.summarySentence,
  summaryLabel: result.summaries.summaryLabel,
  participants: buildPersonalUploadParticipants(job),
  duration: result.durationSeconds,
  transcribeMeeting: true,
  generateNotes: true,
  ownershipScope: "personal",
  ownerUserId: job.ownerUserId,
  meetingCreatorId: job.ownerUserId,
  status: MEETING_STATUS.COMPLETE,
  notesVersion: result.notes ? 1 : undefined,
  notesLastEditedBy: result.notes ? job.ownerUserId : undefined,
  notesLastEditedAt: result.notes ? completedAt : undefined,
  notesHistory: buildNotesHistory(result.notes, job.ownerUserId, completedAt),
  transcriptS3Key: result.transcriptS3Key,
  audioS3Key: result.audioS3Key,
  processing: result.processing,
});

const markPersonalMediaUploadComplete = async (
  job: PersonalMediaUploadJobRecord,
  identity: PersonalUploadMeetingIdentity,
  result: PersonalUploadProcessingResult,
  completedAt: string,
  instanceId: string,
  history: MeetingHistory,
  onDurable?: () => void,
) =>
  writeClaimedHistory(
    job,
    history,
    instanceId,
    {
      ...job,
      status: "complete",
      meetingGuildId: identity.guildId,
      meetingId: identity.meetingId,
      channelId_timestamp: identity.channelIdTimestamp,
      durationSeconds: result.durationSeconds,
      segmentCount: result.segmentCount ?? job.segmentCount,
      uploadedSegmentCount:
        result.uploadedSegmentCount ?? job.uploadedSegmentCount,
      processedSegmentCount:
        result.processedSegmentCount ?? job.processedSegmentCount,
      errorMessage: undefined,
      retryable: undefined,
      claimExpiresAt: undefined,
      processingOwnerInstanceId: undefined,
      completedAt,
      updatedAt: completedAt,
    },
    onDurable,
  );

const markPersonalMediaUploadFailed = async (
  job: PersonalMediaUploadJobRecord,
  error: unknown,
  instanceId: string,
) => {
  const now = new Date().toISOString();
  const attempts = job.attempts ?? 1;
  const retryable = attempts < PERSONAL_MEDIA_UPLOAD_MAX_PROCESSING_ATTEMPTS;
  assertPersonalProcessingActive(job);
  const updated = await updateClaimedPersonalMediaUploadJobRecord(
    {
      ...job,
      status: retryable ? "queued" : "failed",
      errorMessage:
        error instanceof Error ? error.message : "Processing failed.",
      retryable,
      claimExpiresAt: undefined,
      processingOwnerInstanceId: undefined,
      queuedAt: retryable ? now : job.queuedAt,
      updatedAt: now,
    },
    instanceId,
  );
  if (!updated) throw new Error("Personal processing claim lost");
};

const writeTerminalFailureMeeting = async (
  job: PersonalMediaUploadJobRecord,
  error: unknown,
  instanceId: string,
) => {
  const attempts = job.attempts ?? 1;
  if (attempts < PERSONAL_MEDIA_UPLOAD_MAX_PROCESSING_ATTEMPTS) return;

  const identity = buildJobMeetingKey(job);
  const existing = await getMeetingHistoryService(
    identity.guildId,
    identity.channelIdTimestamp,
  );
  if (
    existing?.status === MEETING_STATUS.COMPLETE &&
    existing.processing?.transcription &&
    existing.processing.transcription !== "failed"
  ) {
    return;
  }
  const processing =
    error instanceof PersonalUploadProcessingError
      ? error.processing
      : ({
          notes: "skipped",
          summary: "skipped",
        } as const);
  await writeClaimedHistory(
    job,
    {
      ...(existing ?? {
        guildId: identity.guildId,
        channelId_timestamp: identity.channelIdTimestamp,
        meetingId: identity.meetingId,
        channelId: PERSONAL_UPLOAD_CHANNEL_ID,
        timestamp: identity.timestamp,
        participants: buildPersonalUploadParticipants(job),
        duration: job.durationSeconds ?? 0,
        transcribeMeeting: true,
        generateNotes: true,
        ownershipScope: "personal" as const,
        ownerUserId: job.ownerUserId,
        meetingCreatorId: job.ownerUserId,
      }),
      status: MEETING_STATUS.COMPLETE,
      processing,
    },
    instanceId,
  );
};

const readTerminalSegmentCounts = async (job: PersonalMediaUploadJobRecord) => {
  if (job.uploadOrigin !== "desktop_recording") {
    return { processedSegmentCount: 0, segmentCount: 0 };
  }
  try {
    return summarizeRecordingSegmentProgress(
      await listPersonalRecordingUploadSegments(job.uploadId),
    );
  } catch (error) {
    console.error("Failed to read terminal personal upload segment progress", {
      uploadId: job.uploadId,
      error: buildProviderFailureObservation(error),
    });
    // Keep the last observed counts. Null explicitly means no count was available.
    return {
      processedSegmentCount: job.processedSegmentCount ?? null,
      segmentCount: job.segmentCount ?? null,
    };
  }
};

const buildFailedUploadTerminalFacts = async (
  job: PersonalMediaUploadJobRecord,
  resolvedError: unknown,
  result: PersonalUploadProcessingResult | undefined,
): Promise<PersonalUploadTerminalFacts> => {
  const progress = await readTerminalSegmentCounts(job);
  return {
    processing:
      resolvedError instanceof PersonalUploadProcessingError
        ? resolvedError.processing
        : {
            notes: "skipped",
            summary: "skipped",
          },
    failedChunks:
      resolvedError instanceof PersonalUploadProcessingError
        ? resolvedError.failedChunks
        : 0,
    processedSegmentCount:
      result?.processedSegmentCount ?? progress.processedSegmentCount,
    segmentCount: result?.segmentCount ?? progress.segmentCount,
    jobStatus: "failed",
  };
};

export async function processPersonalMediaUpload(
  job: PersonalMediaUploadJobRecord,
  instanceId: string,
  signal?: AbortSignal,
  onDurable?: () => void,
) {
  await requireUnpausedPersonalMediaUpload(job);
  // Progress observations belong to this attempt, not the caller's job object.
  job = { ...job };
  if (signal) processingSignals.set(job, signal);
  assertPersonalProcessingActive(job);
  await withPersonalUploadProcessingTrace(job, async () => {
    const tempRoot = await ensureTempBaseDir();
    const workDir = path.join(
      tempRoot,
      "personal-upload",
      job.uploadId,
      `attempt-${job.attempts}`,
    );
    await fs.mkdir(workDir, { recursive: true });
    let terminalFacts: PersonalUploadTerminalFacts | undefined;
    let result: PersonalUploadProcessingResult | undefined;
    try {
      result = await processPersonalMediaContent(job, workDir, instanceId);
      const identity = buildJobMeetingKey(job);
      const completedAt = new Date().toISOString();
      const meetingHistory = buildCompletedMeetingHistory(
        job,
        identity,
        result,
        completedAt,
      );
      const committed = await markPersonalMediaUploadComplete(
        job,
        identity,
        result,
        completedAt,
        instanceId,
        meetingHistory,
        onDurable,
      );
      assertPersonalProcessingActive(job);
      try {
        await maybeAutoExportCompletedMeeting(committed, signal);
      } catch (error) {
        assertNotionOutcomeKnown(error, signal);
        console.error(
          "Failed to export completed personal meeting",
          buildProviderFailureObservation(error),
        );
      }
      terminalFacts = {
        processing: result.processing,
        failedChunks: result.failedChunks,
        processedSegmentCount: result.processedSegmentCount ?? 0,
        segmentCount: result.segmentCount ?? 0,
        jobStatus: "complete",
      };
    } catch (error) {
      assertNotionOutcomeKnown(error, signal);
      assertPersonalProcessingActive(job);
      if (job.uploadOrigin === "desktop_recording") {
        await markPersonalRecordingUploadSegmentsFailed(
          job.uploadId,
          error,
          personalMediaClaimForJob(job, instanceId),
          processingSignals.get(job),
        );
      }
      const resolvedError = result
        ? new PersonalUploadProcessingError(
            error,
            result.processing,
            result.failedChunks,
          )
        : error;
      try {
        await writeTerminalFailureMeeting(job, resolvedError, instanceId);
      } catch (historyError) {
        console.error("Failed to finalize personal upload meeting history", {
          uploadId: job.uploadId,
          error: buildProviderFailureObservation(historyError),
        });
        throw historyError;
      }
      await markPersonalMediaUploadFailed(job, error, instanceId);
      onDurable?.();
      console.error("Failed to process personal media upload", {
        uploadId: job.uploadId,
        error: buildProviderFailureObservation(error),
      });
      if (
        (job.attempts ?? 1) >= PERSONAL_MEDIA_UPLOAD_MAX_PROCESSING_ATTEMPTS
      ) {
        terminalFacts = await buildFailedUploadTerminalFacts(
          job,
          resolvedError,
          result,
        );
      }
    } finally {
      if (terminalFacts) {
        recordPersonalUploadTerminal(job.uploadId, terminalFacts);
      }
      await fs.rm(workDir, { recursive: true, force: true });
    }
  });
}
