import { chapterCandidates } from "./meetingChapters";
import { captionChatImages } from "./imageCaptionService";
import { formatChatLogForPrompt } from "./notesPromptService";
import { makeRecordingJob } from "./recordingJob";
import { promises as fs } from "node:fs";
import { config } from "./configService";

import path from "node:path";
import type { Client } from "discord.js";
import type { MeetingHistory } from "../types/db";
import type { MeetingData, MeetingNotesInput } from "../types/meeting-data";
import type {
  MeetingProcessingOutcome,
  TranscriptionOutcome,
} from "../types/meetingProcessing";
import type { Participant } from "../types/participants";
import type { TranscriptPayload, TranscriptSegment } from "../types/transcript";
import {
  buildMeetingRecording,
  captionMeetingImagesStep,
  compileCancelledTranscript,
  compileFinalTranscript,
  compileTranscriptForUpload,
  resolveMeetingCancellation,
  settleCapturedAudio,
  type MeetingCancellation,
} from "./meetingCaptureWrapUp";
import { createMeetingTranscriptCompiler } from "./transcriptCompilationService";
import { assertMeetingProcessingSucceeded } from "../utils/meetingProcessing";
import {
  liveMeetingNotesInput,
  prepareLiveMeetingNotesInput,
} from "./liveMeetingNotesService";
import {
  ensureSpeakerParticipants,
  meetingTranscriptObject,
} from "./uploadService";
import { ensureTempBaseDir, getMeetingTempDir } from "./tempFileService";
import {
  INTERRUPTED_CAPTURE_NOTICE,
  InvalidRecoveryContent,
  liveShapedNotesInput,
  currentFrozenModel,
  readRecoveryContent,
  recoveredTranscriptionOutcome,
  recoverTranscript,
  recoveryNotesInput,
  type RecoveryContent,
  type RecoveryReader,
} from "./meetingRecoveryContent";
import { renderCheckpointRecording } from "./recoveryTranscriptionProcessing";
import {
  completionSnapshot,
  resolveCompletionPolicy,
} from "./meetingCompletionPolicyService";
import type { CompletionPolicy } from "../types/meetingCompletionPolicy";
import {
  collectChatLines,
  decideAutoRecordCancellation,
} from "./autoRecordCancellationService";
import type { ChatEntry } from "../types/chat";
import type { RecordingLimitState } from "./recordingLimitService";
import { createRecordingCheckpointService } from "./recordingCheckpointService";
import { LIFECYCLE } from "./lifecycleTiming";
import { fetchJsonFromS3 } from "./storageService";
import { buildCurrentNotesInput } from "./processingRetryNotesInput";
import { formatUserMention } from "../utils/participants";
import { summarizeCaptureCoverage } from "../utils/meetingCaptureNotice";
import type {
  CaptureCoverageSummary,
  RecordingCaptureState,
} from "../types/recordingCheckpoint";

export type FinishInput = {
  source: "normal" | "recovery";
  liveCheckpoint?: boolean;
  notesInput: MeetingNotesInput;
  /** "" when nothing usable was said or transcription is off. */
  transcript: string;
  /** Absent when the transcript key is already recorded. */
  transcriptUpload?: { key: string; body: Buffer };
  chapterTranscriptKey?: string;
  processing: MeetingProcessingOutcome;
  participants: Participant[];
  hasSavedAudio: boolean;
  cancel?: { reason?: string };
  /**
   * Auto-record notices a cancellation deletes. The normal loader's only
   * (recovery has no ids), and carried whatever the loader decided, because a
   * cancel close wrote on the row overrides a loader that would proceed.
   */
  noticeMessageIds?: string[];
  /** The completion policy snapshot the proceed-or-cancel decision is written onto. */
  completionPolicy?: CompletionPolicy;
  /** Live chat, normal loader only; a checkpoint keeps chat context text, not entries. */
  chatEntries?: ChatEntry[];
  /** The in-meeting limit notice state, so the weekly notice does not repeat it. */
  recordingLimitNotice?: RecordingLimitState;
  recordingPath?: string;
  /** Live encoder finishes independently. Readers and directory cleanup join it. */
  recordingReady?: Promise<string | undefined>;
  recordingJob?: MeetingHistory["recordingJob"];
  /** Deleted by the pipeline once the meeting is finished. */
  localDirectory?: string;
  /** Saved audio as the checkpoint confirms it, which an interrupted meeting's notice reports. */
  captureCoverage?: CaptureCoverageSummary;
  audioLoss?: MeetingHistory["audioLoss"];
  /** Replaces the row's capture state: a complete capture the checkpoint does not prove complete. */
  capture?: RecordingCaptureState;
};

const MS_PER_SECOND = 1000;

const runEffect = <T>(run: () => Promise<T>): Promise<T> => run();

function withSignal(
  input: MeetingNotesInput,
  signal: AbortSignal,
): MeetingNotesInput {
  return {
    ...input,
    signal: input.signal ? AbortSignal.any([input.signal, signal]) : signal,
  };
}

function cancelReason(
  meeting: MeetingData,
  cancellation: Exclude<MeetingCancellation, { kind: "proceed" }>,
): NonNullable<FinishInput["cancel"]> {
  return {
    reason:
      cancellation.kind === "automatic"
        ? cancellation.decision.reason
        : meeting.cancellationReason,
  };
}

async function normalFinishInput(
  meeting: MeetingData,
  fields: Pick<FinishInput, "notesInput" | "transcript" | "recordingPath"> &
    Pick<FinishInput, "cancel">,
): Promise<FinishInput> {
  await ensureSpeakerParticipants(meeting);
  let transcriptUpload: FinishInput["transcriptUpload"];
  if (fields.transcript && !meeting.transcriptS3Key) {
    const object = meetingTranscriptObject(meeting, fields.transcript);
    transcriptUpload = { key: object.key, body: Buffer.from(object.body) };
  }
  return {
    source: "normal",
    ...fields,
    ...(transcriptUpload ? { transcriptUpload } : {}),
    processing: meeting.processing ?? {},
    participants: [...meeting.participants.values()],
    // A live capture with no speech is an empty recording, not a missing one:
    // the empty-transcript rules apply, never the silent no-audio failure.
    hasSavedAudio: true,
    completionPolicy: completionSnapshot(meeting),
    chatEntries: meeting.chatLog,
    noticeMessageIds: meeting.messagesToDelete,
    recordingLimitNotice: meeting.recordingLimitNotice,
    localDirectory: getMeetingTempDir(meeting),
    ...(meeting.recordingPreservationFailure?.coverage
      ? {
          captureCoverage: summarizeCaptureCoverage(
            meeting.recordingPreservationFailure.coverage,
          ),
        }
      : {}),
  };
}

/**
 * Delivery edits the recording message the stop marked as processing, so a
 * fast finish must not let that earlier edit land last. Bounded, because the
 * edit runs beside close and may hang.
 */
async function processingMessageSettled(
  meeting: MeetingData,
  signal: AbortSignal,
): Promise<void> {
  const shown = meeting.processingMessageShown;
  if (!shown) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopWaiting: () => void = () => undefined;
  const bound = new Promise<void>((resolve) => {
    stopWaiting = resolve;
    timer = setTimeout(resolve, LIFECYCLE.processingMessageWaitMs);
    signal.addEventListener("abort", stopWaiting, { once: true });
  });
  try {
    await Promise.race([shown, bound]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stopWaiting);
  }
  signal.throwIfAborted();
}

/**
 * Builds the finish input from what the closing worker holds: the in-memory
 * transcript compile and the locally mixed recording.
 */
export async function loadNormalFinishInput(
  meeting: MeetingData,
  client: Client,
  signal: AbortSignal,
): Promise<FinishInput> {
  signal.throwIfAborted();
  await processingMessageSettled(meeting, signal);
  await settleCapturedAudio(meeting, signal);
  signal.throwIfAborted();
  const cancellation = await resolveMeetingCancellation(meeting);
  signal.throwIfAborted();
  if (cancellation.kind !== "proceed") {
    const transcript =
      (await compileCancelledTranscript(client, meeting)) ?? "";
    signal.throwIfAborted();
    return normalFinishInput(meeting, {
      notesInput: withSignal(liveMeetingNotesInput(meeting), signal),
      transcript,
      recordingPath: meeting.audioData.outputFileName,
      cancel: cancelReason(meeting, cancellation),
    });
  }

  signal.throwIfAborted();
  let transcript = "";
  if (meeting.transcribeMeeting) {
    const compile = createMeetingTranscriptCompiler(client, meeting);
    await compileFinalTranscript(meeting, compile);
    // Failed, partial-on-complete or lossy transcription throws, as the old
    // path does, so the attempt is retried rather than saved as terminal.
    assertMeetingProcessingSucceeded(meeting);
    signal.throwIfAborted();
    if (meeting.generateNotes) await captionMeetingImagesStep(meeting);
    signal.throwIfAborted();
    transcript = await compileTranscriptForUpload(meeting, compile);
    signal.throwIfAborted();
  }
  const notesInput = await prepareLiveMeetingNotesInput(meeting);
  signal.throwIfAborted();
  const input = await normalFinishInput(meeting, {
    notesInput: withSignal(notesInput, signal),
    transcript,
    recordingPath: meeting.audioData.outputFileName,
  });
  signal.throwIfAborted();
  if (config.storage.recordingMixFunction) {
    // Capture-only workers use the checkpoint loader. A rolling legacy caller
    // can still hand off its committed final checkpoint without starting an encoder.
    if (meeting.finalAudioCheckpoint)
      input.recordingJob = makeRecordingJob(
        meeting.finalAudioCheckpoint,
        [],
        config.storage.finishWorkerVersions?.renderer,
      );
    input.recordingPath = undefined;
    return input;
  }
  input.recordingReady = buildMeetingRecording(meeting, signal).catch(
    (error: unknown) => {
      if (!signal.aborted)
        console.warn(
          "Meeting mix unavailable, using combined recording",
          error,
        );
      return input.recordingPath;
    },
  );
  return input;
}

/** Shapes the input from the row alone, for outcomes that generate no notes. */
function savedRowNotesInput(
  history: MeetingHistory,
  signal: AbortSignal,
  finalTranscript = "",
): MeetingNotesInput {
  return {
    meetingId: history.meetingId,
    guildId: history.guildId,
    channelId: history.channelId,
    generateNotes: history.generateNotes,
    transcribeMeeting: history.transcribeMeeting,
    startTime: new Date(history.timestamp),
    finalTranscript,
    meetingName: history.meetingName,
    tags: history.tags,
    participants: new Map(history.participants.map((p) => [p.id, p])),
    attendance: new Set(
      history.participants.map((p) => formatUserMention(p.id)),
    ),
    creator: { id: history.meetingCreatorId ?? "" },
    guild: { id: history.guildId, name: "", description: "" },
    voiceChannel: { id: history.channelId, name: "" },
    signal,
  };
}

/** The input the row alone provides, with no saved artifact read. */
export function withoutSavedAudio(
  history: MeetingHistory,
  signal: AbortSignal,
): FinishInput {
  return {
    source: "recovery",
    notesInput: savedRowNotesInput(history, signal),
    transcript: "",
    processing: {},
    participants: history.participants,
    hasSavedAudio: false,
  };
}

/** The cancel the policy decides, evaluating an undecided auto-recording over its spoken text. */
async function recoveredCancel(
  history: MeetingHistory,
  snapshot: CompletionPolicy | undefined,
  policy: ReturnType<typeof resolveCompletionPolicy>,
  spokenText: string | undefined,
  signal: AbortSignal,
  chatEntries?: ChatEntry[],
): Promise<FinishInput["cancel"]> {
  if (policy === "cancel") return {};
  if (policy !== "unknown" || !snapshot) return undefined;
  return recoveredAutoRecordCancellation(
    history,
    snapshot,
    spokenText,
    signal,
    chatEntries,
  );
}

/**
 * The row alone does not prove silence: close also records a complete capture
 * when its final flush failed and it kept the audio for a local finish. Only a
 * completed final flush leaves a manifest recording the capture as complete.
 */
function endedCompleteSilent(
  history: MeetingHistory,
  content: RecoveryContent,
) {
  return (
    history.capture?.kind === "complete" &&
    content.manifest.captureState.kind === "complete"
  );
}

/**
 * A capture the checkpoint proves ended complete, with no audio piece saved,
 * is a recording in which nobody spoke, so it takes the empty-transcript rules
 * a live capture with no speech takes, never the silent no-audio failure.
 */
async function emptyRecording(
  history: MeetingHistory,
  content: RecoveryContent,
  signal: AbortSignal,
): Promise<FinishInput> {
  const snapshot = history.completionPolicy ?? content.context.completion;
  const policy = resolveCompletionPolicy(snapshot, false);
  const transcribe =
    policy !== "cancel" && content.manifest.capture.requested.transcribeMeeting;
  const cancel = await recoveredCancel(
    history,
    snapshot,
    policy,
    "",
    signal,
    content.context.closeInput?.chatEntries,
  );
  signal.throwIfAborted();
  const processing: MeetingProcessingOutcome = transcribe
    ? { transcription: "empty" }
    : {};
  const notesInput = savedRowNotesInput(history, signal);
  notesInput.processing = processing;
  return {
    source: "recovery",
    notesInput,
    transcript: "",
    processing,
    ...closeInput(content, history),
    participants: recoveredParticipants(history, content),
    hasSavedAudio: true,
    captureCoverage: summarizeCaptureCoverage(content.coverage),
    ...(cancel ? { cancel } : {}),
  };
}

/**
 * Only a manifest that lists no audio means nothing was recorded, silence
 * when it records a complete capture. Listed audio that no longer verifies,
 * whatever the capture state, was lost after commit: it is retried and given
 * up with a notice, never failed silently or reported as nobody speaking.
 */
async function withoutVerifiedAudio(
  history: MeetingHistory,
  content: RecoveryContent,
  signal: AbortSignal,
): Promise<FinishInput> {
  const listedAudio = content.manifest.artifacts.some(
    (item) => item.kind === "audio",
  );
  if (listedAudio)
    throw new InvalidRecoveryContent("Saved audio failed verification");
  return endedCompleteSilent(history, content)
    ? emptyRecording(history, content, signal)
    : withoutSavedAudio(history, signal);
}

/**
 * Interrupted when the row says so, or when the manifest does not record a
 * complete capture: a row also says complete when close kept the audio for a
 * local finish after its final flush failed, and the checkpoint then lacks
 * the unsaved tail. Only a completed final flush leaves a complete manifest.
 */
function interruptedCapture(history: MeetingHistory, content: RecoveryContent) {
  return (
    history.capture?.kind === "interrupted" ||
    content.manifest.captureState.kind !== "complete"
  );
}

/** The row's complete capture restated as interrupted, when the checkpoint does not prove it. */
function unprovenCompleteCapture(
  history: MeetingHistory,
  interrupted: boolean,
): RecordingCaptureState | undefined {
  const capture = history.capture;
  if (!interrupted || capture?.kind !== "complete") return undefined;
  return {
    kind: "interrupted",
    startedAt: capture.startedAt,
    endedAt: capture.endedAt,
    detectedAt: new Date().toISOString(),
  };
}

type RecoveredTranscript = {
  text: string;
  segments?: TranscriptSegment[];
  upload?: FinishInput["transcriptUpload"];
  /**
   * The segments' own text joined as the live path joins per-file text, with
   * no speaker or time prefix. Absent when a stored transcript has no segments.
   */
  spokenText?: string;
};

const joinSegmentText = (segments: TranscriptSegment[]) =>
  segments
    .map((segment) => segment.text)
    .filter((text): text is string => Boolean(text?.trim()))
    .join(" ");

async function storedTranscript(
  key: string,
  signal: AbortSignal,
): Promise<RecoveredTranscript | undefined> {
  const stored = await fetchJsonFromS3<TranscriptPayload>(key, signal);
  if (stored?.text === undefined) return undefined;
  return {
    text: stored.text,
    ...(stored.segments
      ? {
          segments: stored.segments,
          spokenText: joinSegmentText(stored.segments),
        }
      : {}),
  };
}

/**
 * With no verified audio the saved transcript is the only content left, so a
 * failed read is thrown: the attempt is retried and its give-up records a
 * processing outcome, rather than reading as a start that recorded nothing.
 */
async function requiredStoredTranscript(
  key: string,
  signal: AbortSignal,
): Promise<RecoveredTranscript> {
  const stored = await storedTranscript(key, signal);
  if (!stored) throw new InvalidRecoveryContent("Saved transcript unavailable");
  return stored;
}

async function recoveredTranscript(
  history: MeetingHistory,
  content: RecoveryContent,
  reader: RecoveryReader,
  signal: AbortSignal,
  hasAudio: boolean,
): Promise<RecoveredTranscript> {
  if (history.transcriptS3Key) {
    const stored = hasAudio
      ? await storedTranscript(history.transcriptS3Key, signal)
      : await requiredStoredTranscript(history.transcriptS3Key, signal);
    if (stored) return stored;
  }
  const { text, segments } = await recoverTranscript(
    content,
    reader,
    signal,
    runEffect,
  );
  const spokenText = joinSegmentText(segments);
  if (!text.trim() || history.transcriptS3Key) return { text, spokenText };
  const body = Buffer.from(
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      guildId: history.guildId,
      channelId: history.channelId,
      meetingId: history.meetingId,
      text,
      processing: content.processing,
      segments,
      timingBasis: "sample_cursor_with_observed_gaps",
      coverage: content.coverage,
    }),
  );
  return {
    text,
    spokenText,
    segments,
    upload: {
      key: `${content.manifest.artifactFolder}transcript.json`,
      body,
    },
  };
}

/**
 * Mixes the verified pieces into a temporary directory directly under the
 * shared temp base, so deleting it removes everything the loader created.
 * The recording upload is best effort, so a failed render yields no recording
 * rather than failing the finish; only cancellation propagates.
 */
async function renderRecoveredRecording(
  history: MeetingHistory,
  content: RecoveryContent,
  reader: RecoveryReader,
  signal: AbortSignal,
): Promise<
  Pick<FinishInput, "recordingPath" | "localDirectory" | "recordingJob">
> {
  if (config.storage.recordingMixFunction && history.checkpoint) {
    const missing = new Set(content.missing.map((item) => item.object.key));
    const omitted = content.manifest.artifacts
      .filter((item) => item.kind === "audio")
      .flatMap((item, index) => (missing.has(item.object.key) ? [index] : []));
    return {
      recordingJob: makeRecordingJob(
        history.checkpoint,
        omitted,
        history.finishWorkerVersions?.renderer,
      ),
    };
  }
  const directory = await fs.mkdtemp(
    path.join(await ensureTempBaseDir(), `recovery-mix-${history.meetingId}-`),
  );
  try {
    const recordingPath = await renderCheckpointRecording(
      content,
      reader,
      directory,
      signal,
    );
    return {
      ...(recordingPath ? { recordingPath } : {}),
      localDirectory: directory,
    };
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true });
    signal.throwIfAborted();
    console.error("Recovered recording render failed", {
      guildId: history.guildId,
      meetingId: history.meetingId,
      error,
    });
    return {};
  }
}

/**
 * The normal loader's automatic evaluation for an undecided auto-recording,
 * over the row's snapshot and the recovered content. A check that cannot run
 * or fails proceeds: it must never fail the finish or cancel by default.
 * The model configuration is the role default, since the checkpoint freezes
 * no cancellation model. Only a meeting with no chat messages is evaluated:
 * the checkpoint keeps formatted chat context, not the messages, and the
 * model must not judge content it cannot see. An abort of the attempt is
 * rethrown, never treated as proceed.
 */
async function recoveredAutoRecordCancellation(
  history: MeetingHistory,
  snapshot: CompletionPolicy,
  transcriptText: string | undefined,
  signal: AbortSignal,
  chatEntries?: ChatEntry[],
): Promise<FinishInput["cancel"]> {
  if (!snapshot.isAutoRecording || snapshot.dismissed) return undefined;
  try {
    if (snapshot.elapsedMilliseconds === undefined)
      throw new Error("Original auto-record duration is unavailable");
    if (transcriptText === undefined)
      throw new Error("Stored transcript has no segments to evaluate");
    if (snapshot.chatMessageCount > 0 && !chatEntries)
      throw new Error("Original chat messages are unavailable");
    const decision = await decideAutoRecordCancellation({
      policy: snapshot.policy,
      durationSeconds: Math.floor(snapshot.elapsedMilliseconds / MS_PER_SECOND),
      chatMessageCount: snapshot.chatMessageCount,
      content: async () => ({
        transcriptText,
        chatLines: collectChatLines({ chatLog: chatEntries ?? [] }),
      }),
      meetingId: history.meetingId,
      guildId: history.guildId,
      channelId: history.channelId,
      signal,
    });
    return decision.cancel ? { reason: decision.reason } : undefined;
  } catch (error) {
    signal.throwIfAborted();
    console.warn(
      "Recovered auto-record cancellation check failed; proceeding",
      {
        guildId: history.guildId,
        meetingId: history.meetingId,
        error,
      },
    );
    return undefined;
  }
}

async function generatedNotesInput(
  history: MeetingHistory,
  content: RecoveryContent,
  transcriptText: string,
  signal: AbortSignal,
  interrupted: boolean,
): Promise<MeetingNotesInput> {
  const chatLog = content.context.closeInput?.chatEntries;
  const settings = content.context.settings;
  if (
    chatLog?.length &&
    settings.availability === "available" &&
    settings.value.models.imageCaption
  ) {
    const { model, params } = currentFrozenModel(
      "imageCaption",
      settings.value.models.imageCaption,
      history.meetingId,
    );
    await captionChatImages({
      chatLog,
      visionConfig: settings.value.visionCaptions,
      model,
      modelParams: params,
      signal,
      tracing: {
        traceName: "image-caption",
        generationName: "image-caption",
        sessionId: history.meetingId,
        userId: history.meetingCreatorId,
        tags: ["feature:image_caption"],
        metadata: {
          guildId: history.guildId,
          channelId: history.channelId,
          meetingId: history.meetingId,
        },
      },
    });
    content.context.chatContext =
      formatChatLogForPrompt({
        chatLog,
        runtimeConfig: { visionCaptions: settings.value.visionCaptions },
      }) ?? "";
  }
  return liveShapedNotesInput(
    recoveryNotesInput(history, content, transcriptText, signal, interrupted),
    history,
    interrupted,
  );
}

/** Where a recovered meeting's transcript and generation inputs come from. */
type RecoverySource = {
  chatEntries?: ChatEntry[];
  interrupted: boolean;
  snapshot: CompletionPolicy | undefined;
  requested: { transcribeMeeting: boolean; generateNotes: boolean };
  transcript: () => Promise<RecoveredTranscript>;
  notesInput: (transcriptText: string) => Promise<MeetingNotesInput>;
  /** The outcome of a spoken transcript whose notes input records none. */
  transcription: TranscriptionOutcome;
};

/** The policy, transcript, cancellation and notes input every recovered meeting shares. */
async function recoveredGeneration(
  history: MeetingHistory,
  source: RecoverySource,
  signal: AbortSignal,
) {
  const policy = resolveCompletionPolicy(source.snapshot, source.interrupted);
  const transcribe = policy !== "cancel" && source.requested.transcribeMeeting;
  const transcript = transcribe
    ? await source.transcript()
    : { text: "", spokenText: "" };
  signal.throwIfAborted();
  // "unknown" is never returned for an interrupted capture, which always proceeds.
  const cancel = await recoveredCancel(
    history,
    source.snapshot,
    policy,
    transcript.spokenText,
    signal,
    source.chatEntries,
  );
  signal.throwIfAborted();

  const spoken = transcribe && Boolean(transcript.text.trim());
  // Saved generation inputs are read only when notes will be generated, as
  // today's recovery does, so unavailable prompts cannot fail other outcomes.
  const notesInput =
    !cancel && spoken && source.requested.generateNotes
      ? await source.notesInput(transcript.text)
      : savedRowNotesInput(history, signal, transcript.text);
  const processing: MeetingProcessingOutcome = !transcribe
    ? {}
    : !spoken
      ? { transcription: "empty" }
      : (notesInput.processing ?? { transcription: source.transcription });
  notesInput.processing = processing;
  return { transcript, cancel, notesInput, processing };
}

/**
 * A row whose transcript was saved before any checkpoint was: there are no
 * frozen inputs, so notes use the row and the server's current settings, as a
 * processing retry does. No manifest proves the capture complete, so it is
 * recovered as interrupted.
 */
async function savedTranscriptWithoutCheckpoint(
  history: MeetingHistory,
  transcriptS3Key: string,
  signal: AbortSignal,
): Promise<FinishInput> {
  const { transcript, cancel, notesInput, processing } =
    await recoveredGeneration(
      history,
      {
        interrupted: true,
        snapshot: history.completionPolicy,
        requested: history,
        transcript: () => requiredStoredTranscript(transcriptS3Key, signal),
        notesInput: async (text) => ({
          ...(await buildCurrentNotesInput(history, text, signal)),
          captureNotice: INTERRUPTED_CAPTURE_NOTICE,
        }),
        transcription: "partial",
      },
      signal,
    );
  const capture = unprovenCompleteCapture(history, true);
  return {
    source: "recovery",
    notesInput,
    transcript: transcript.text,
    processing,
    participants: history.participants,
    hasSavedAudio: true,
    ...(cancel ? { cancel } : {}),
    ...(capture ? { capture } : {}),
  };
}

/**
 * Rebuilds the finish input from the history row and the checkpoint in S3,
 * transcribing only audio pieces that have no transcript yet. A saved
 * transcript is looked for before concluding there is nothing to work from.
 */
function closeInput(content: RecoveryContent, history: MeetingHistory) {
  const closed = content.context.closeInput;
  return closed
    ? {
        liveCheckpoint: !interruptedCapture(history, content),
        chatEntries: closed.chatEntries,
        noticeMessageIds: closed.noticeMessageIds,
        recordingLimitNotice: closed.limitNoticeAlreadySent
          ? { deliveryUnknown: true }
          : undefined,
      }
    : {};
}

function recoveredParticipants(
  history: MeetingHistory,
  content: RecoveryContent,
) {
  const avatars = new Map(
    (history.participants ?? []).map(({ id, avatarUrl }) => [id, avatarUrl]),
  );
  return content.context.participants.map((person) => ({
    ...person,
    avatarUrl: avatars.get(person.id),
  }));
}

function prepareChapters(
  history: MeetingHistory,
  transcript: RecoveredTranscript,
  notesInput: MeetingNotesInput,
  recordingJob: FinishInput["recordingJob"],
  eligible: boolean,
) {
  if (!eligible || !recordingJob || !transcript.segments) return undefined;
  notesInput.chapterCandidates = chapterCandidates(
    transcript.segments,
    history.checkpoint?.capture.captureStartedAt,
  );
  return history.transcriptS3Key ?? transcript.upload?.key;
}

/**
 * Downloading every piece of a long recording holds up its notes, so the first
 * attempt checks saved audio by size. Audio is still checksummed where it is
 * used: the mix leaves out a corrupt piece, and transcription fails the
 * attempt, so the retry checksums every piece and leaves that one out. Once
 * the result is saved nothing waits for this check, so it is always a checksum.
 */
async function readSavedRecording(
  history: MeetingHistory,
  reader: RecoveryReader,
  signal: AbortSignal,
) {
  const audioCheck =
    history.finish?.attempts || history.finish?.phase === "deliver"
      ? "checksum"
      : "size";
  const startedAt = performance.now();
  const content = await readRecoveryContent(
    history,
    reader,
    signal,
    audioCheck,
  );
  console.info("Saved recording checked", {
    guildId: history.guildId,
    meetingId: history.meetingId,
    audioCheck,
    artifacts: content.manifest.artifacts.length,
    missing: content.missing.length,
    durationMs: Math.round(performance.now() - startedAt),
  });
  return content;
}

export async function loadRecoveryFinishInput(
  history: MeetingHistory,
  signal: AbortSignal,
  reader: RecoveryReader = createRecordingCheckpointService(),
): Promise<FinishInput> {
  signal.throwIfAborted();
  if (!history.checkpoint)
    return history.transcriptS3Key
      ? savedTranscriptWithoutCheckpoint(
          history,
          history.transcriptS3Key,
          signal,
        )
      : withoutSavedAudio(history, signal);
  const content = await readSavedRecording(history, reader, signal);
  signal.throwIfAborted();
  const hasAudio = content.verified.some((item) => item.kind === "audio");
  if (!hasAudio && !history.transcriptS3Key)
    return withoutVerifiedAudio(history, content, signal);

  const interrupted = interruptedCapture(history, content);
  const { transcript, cancel, notesInput, processing } =
    await recoveredGeneration(
      history,
      {
        interrupted,
        snapshot: history.completionPolicy ?? content.context.completion,
        chatEntries: content.context.closeInput?.chatEntries,
        requested: content.manifest.capture.requested,
        transcript: () =>
          recoveredTranscript(history, content, reader, signal, hasAudio),
        notesInput: async (text) =>
          generatedNotesInput(history, content, text, signal, interrupted),
        transcription: recoveredTranscriptionOutcome(content, interrupted),
      },
      signal,
    );

  const recording = hasAudio
    ? await renderRecoveredRecording(history, content, reader, signal)
    : {};
  const capture = unprovenCompleteCapture(history, interrupted);
  return {
    source: "recovery",
    notesInput,
    transcript: transcript.text,
    ...(transcript.upload ? { transcriptUpload: transcript.upload } : {}),
    chapterTranscriptKey: prepareChapters(
      history,
      transcript,
      notesInput,
      recording.recordingJob,
      !cancel && !interrupted,
    ),
    processing,
    ...closeInput(content, history),
    participants: recoveredParticipants(history, content),
    hasSavedAudio: true,
    captureCoverage: summarizeCaptureCoverage(content.coverage),
    audioLoss: content.audioLoss,
    ...(cancel ? { cancel } : {}),
    ...(capture ? { capture } : {}),
    ...recording,
  };
}
