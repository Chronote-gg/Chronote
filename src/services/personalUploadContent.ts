import { promises as fs } from "node:fs";
import path from "node:path";
import type { PersonalMediaUploadJobRecord } from "../types/db";
import type { TranscriptSegment } from "../types/transcript";
import type { MeetingProcessingOutcome } from "../types/meetingProcessing";
import { classifyUploadTranscription } from "../utils/meetingProcessing";
import { buildPersonalMeetingGuildId } from "../utils/meetingOwnership";
import { mixAudioFiles } from "./personalUploadAudio";
import {
  isDiarizedTranscript,
  participantRosterFor,
} from "./personalRecordingDiarizedSource";
import {
  processPersonalRecordingSegmentSource,
  processPersonalRecordingSource,
  summarizeRecordingSegmentProgress,
  type ProcessedPersonalRecordingSource,
} from "./personalRecordingSources";
import {
  assertPersonalProcessingActive,
  personalArtifactPrefix,
  personalUploadSignal,
} from "./personalUploadAttempt";
import {
  downloadAndNormalizeMedia,
  transcribeNormalizedAudio,
} from "./personalUploadTranscription";
import { uploadObjectToS3 } from "./storageService";
import { listPersonalRecordingUploadSegments } from "./personalMediaUploadService";
import { generateOpenAINotes } from "./openaiTextService";
import { resolveGlobalTextModel } from "./modelChoiceService";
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

const PERSONAL_UPLOAD_CHANNEL_NAME = "Uploaded media";
const PERSONAL_UPLOAD_SERVER_NAME = "Personal";

export type PersonalUploadProcessingResult = {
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

export class PersonalUploadProcessingError extends Error {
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
    signal: personalUploadSignal(job),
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
  const signal = personalUploadSignal(job);
  const { model, params } = await resolveGlobalTextModel(
    "meetingSummary",
    signal,
  );
  return generateMeetingSummaries({
    signal,
    modelOverride: model,
    modelParams: params,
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
    { signal: personalUploadSignal(job) },
  );
  assertPersonalProcessingActive(job);
  const transcriptS3Key = await uploadObjectToS3(
    `${folder}transcript.json`,
    buildTranscriptArtifact(job, transcript),
    "application/json",
    { signal: personalUploadSignal(job) },
  );
  return { audioS3Key, transcriptS3Key };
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
      participantRoster: participantRosterFor(input.diarized),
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
  const { model, params } = await resolveGlobalTextModel("notes", input.signal);
  const chatParams = resolveChatParamsForRole({
    role: "notes",
    model,
    config: params,
  });
  input.signal?.throwIfAborted();
  const content = await generateOpenAINotes({
    model,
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

function requireUploadTranscription(
  usableSegments: number,
  failedChunks: number,
) {
  const transcription = classifyUploadTranscription({
    usableSegments,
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
  return transcription;
}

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
    personalUploadSignal(job),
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
  const transcription = requireUploadTranscription(
    transcriptArtifact.segments.filter((segment) =>
      Boolean(segment.text?.trim()),
    ).length,
    failedChunks,
  );
  return {
    ...(await finalizePersonalUploadContent(
      job,
      audioPath,
      transcriptArtifact,
      transcription,
      failedChunks,
      true,
      isDiarizedTranscript(job, transcriptArtifact.segments),
    )),
    durationSeconds: Math.max(
      0,
      ...processedSources.map((source) => source.durationSeconds),
    ),
  };
};

export const processPersonalMediaContent = async (
  job: PersonalMediaUploadJobRecord,
  workDir: string,
  instanceId: string,
): Promise<PersonalUploadProcessingResult> => {
  if (job.uploadOrigin === "desktop_recording" || job.sourceManifest?.length) {
    return processPersonalRecordingContent(job, workDir, instanceId);
  }

  const { audioPath, durationSeconds } = await downloadAndNormalizeMedia(
    job.sourceS3Key,
    workDir,
    personalUploadSignal(job),
  );
  const transcriptionResult = await transcribeNormalizedAudio(
    job,
    audioPath,
    workDir,
  );
  const transcription = requireUploadTranscription(
    transcriptionResult.text.trim() ? 1 : 0,
    transcriptionResult.failedChunks,
  );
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
