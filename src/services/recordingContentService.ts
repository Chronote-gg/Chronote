import { recordLiveDescriptionSpeech } from "./liveMeetingDescription";
import {
  speechRejectionSchema,
  type SpeechRejection,
} from "../types/speechRejection";
import type { AudioSnippet } from "../types/audio";
import type { SpeechCoverage, SpeechPhase } from "./speechDetectionTypes";
import { recordingPromptLabels } from "./recordingMetadataService";
import type { AudioFileData } from "../types/audio";
import type { TranscriptCorrespondence } from "../types/transcriptCorrespondence";
import {
  combineCorrespondence,
  copyCorrespondence,
} from "../utils/transcriptCorrespondence";
import { TRANSCRIPTION_CLEANUP_LINES_DIFFERENCE_ISSUE } from "../constants";
import {
  freezeCompletionPolicy,
  completionSnapshot,
} from "./meetingCompletionPolicyService";
import { createHash } from "node:crypto";
import type { MeetingData } from "../types/meeting-data";
import type { RecordingCaptureProvenance } from "../types/recordingCheckpoint";
import {
  generationContextSchema,
  completedTranscriptionSchema,
  savedRecordingSettingsSchema,
  type GenerationContextCheckpoint,
  type SavedRecordingSettings,
  type CompletedTranscriptionCheckpoint,
} from "../types/recordingContent";
import {
  collectMeetingContext,
  formatContextForPrompt,
} from "./contextService";
import { config } from "./configService";
import { getMeetingModelOverrides } from "./meetingModelOverrides";
import { getModelChoice } from "./modelFactory";
import { resolveChatParamsForRole } from "./openaiModelParams";
import { snapshotRecordingPrompt } from "./savedRecordingPrompt";
import {
  formatChatLogForPrompt,
  formatParticipantRoster,
  formatRoleRoster,
  isMentionableRole,
  selectRolesForPrompt,
} from "./notesPromptService";

import { formatParticipantLabel } from "../utils/participants";
import {
  captureLossDiagnostics,
  hasMaterialAudioLoss,
} from "../utils/captureIncomplete";
import { getBotNameVariants } from "../utils/botNames";
import { resolveAudioFileTranscript } from "../utils/audioTranscript";
import { listRecentMeetingNamesForPrompt } from "./meetingNameService";

type Frozen = Pick<
  GenerationContextCheckpoint,
  "capture" | "settings" | "context" | "prompts" | "recentMeetingNames"
> & {
  rejections: Map<string, SpeechRejection>;
  rejectionEvidenceIncomplete: boolean;
  sequence: number;
  phase: "capturing" | "finalizing" | "finalized";
  checkpointedFiles: WeakSet<AudioFileData>;
  pendingFiles: Map<AudioFileData, ReturnType<typeof selectFile>>;
  checkpointedProcessing?: CompletedTranscriptionCheckpoint["processing"];
  checkpointedRejectionOutcomes: Map<string, SpeechRejection["outcome"]>;
  checkpointedRejectionEvidenceIncomplete: boolean;
  aggregate?: {
    files: Map<AudioFileData, string>;
    correspondence?: TranscriptCorrespondence;
  };
  processing?: CompletedTranscriptionCheckpoint["processing"];
};
const snapshots = new WeakMap<MeetingData, Frozen>();
function provenance(meeting: MeetingData): RecordingCaptureProvenance {
  const reservation = meeting.reservation;
  if (
    !reservation ||
    reservation.sessionMode !== "meeting" ||
    !meeting.captureStartedAt
  )
    throw new Error("Recording capture is not attached");
  return {
    ...reservation.historyKey,
    meetingId: reservation.meetingId,
    channelId: meeting.voiceChannel.id,
    ownerInstanceId: reservation.ownerInstanceId,
    executionVersion: reservation.executionVersion,
    reservedAt: new Date(reservation.reservedAt).toISOString(),
    captureStartedAt: meeting.captureStartedAt.toISOString(),
    requested: {
      transcribeMeeting: meeting.transcribeMeeting,
      generateNotes: meeting.generateNotes,
    },
  };
}
// Workers from before the transcription simplification strictly require these
// fields, and a rollback or a rolling deploy can hand one this recording to
// finish or recover. The values make that code run the simplified pipeline: no
// prompt, no echo gate, vote, coalesce or final pass. Delete once
// no pre-simplification worker can run.
const PRE_SIMPLIFICATION_WORKER_FIELDS = {
  transcription: {
    promptEchoEnabled: false,
    voteEnabled: false,
    finalPassEnabled: false,
  },
  transcriptionCoalesceModel: {
    model: "gpt-6.1-terra",
    provider: "openai",
    params: {},
  },
  // Never run while finalPassEnabled is false; only has to satisfy the old schema.
  finalPassSettings: {
    maxSnippetMilliseconds: 60_000,
    chunkSeconds: 300,
    maxRequestBytes: 25 * 1024 * 1024,
    targetMaxChunkBytes: 20 * 1024 * 1024,
    segmentBatchMaxChars: 6000,
    minConfidence: 0.8,
    maxDropRatio: 0.5,
    maxChangeRatio: 0.6,
    previousTailChars: 400,
    minChunkSeconds: 60,
    estimatedMp3BytesPerSecond: 16000,
    repeatWindowSeconds: 180,
  },
  completedFinalPass: "disabled",
  // An empty text prompt compiles to no prompt in the old request path.
  transcriptionPrompt: (label: string) => ({
    availability: "available",
    value: {
      type: "text",
      name: "no-transcription-prompt",
      label,
      version: 1,
      template: "",
    },
  }),
} as const;
function settings(meeting: MeetingData): SavedRecordingSettings {
  const runtime = meeting.runtimeConfig;
  if (!runtime) throw new Error("Original recording settings unavailable");
  const model = (
    role:
      | "notes"
      | "imageCaption"
      | "meetingSummary"
      | "transcription"
      | "transcriptionCleanup",
  ) => {
    const choice = getModelChoice(role, getMeetingModelOverrides(meeting));
    return {
      ...choice,
      params:
        role === "transcription"
          ? {}
          : resolveChatParamsForRole({
              role,
              model: choice.model,
              config: runtime.modelParams?.[role],
            }),
    };
  };
  return savedRecordingSettingsSchema.parse({
    autoCompletion: freezeCompletionPolicy(meeting),
    processing: {
      cleanupMinimumRetainedLineRatio:
        TRANSCRIPTION_CLEANUP_LINES_DIFFERENCE_ISSUE,
      finalPass: PRE_SIMPLIFICATION_WORKER_FIELDS.finalPassSettings,
    },
    models: {
      ...(config.storage.notesFinishFunction
        ? { imageCaption: model("imageCaption") }
        : {}),
      notes: model("notes"),
      meetingSummary: model("meetingSummary"),
      transcription: model("transcription"),
      transcriptionCleanup: model("transcriptionCleanup"),
      transcriptionCoalesce:
        PRE_SIMPLIFICATION_WORKER_FIELDS.transcriptionCoalesceModel,
    },
    transcription: {
      ...runtime.transcription,
      ...PRE_SIMPLIFICATION_WORKER_FIELDS.transcription,
    },
    premiumTranscription: runtime.premiumTranscription,
    dictionary: runtime.dictionary,
    visionCaptions: runtime.visionCaptions,
    notes: {
      longStoryTestMode: config.notes.longStoryTestMode,
      longStoryTargetChars: config.notes.longStoryTargetChars,
      contextTestMode: config.context.testMode,
      enableMemory: config.context.enableMemory,
      memoryDepth: config.context.memoryDepth,
      maxContextLength: config.context.maxContextLength,
    },
  });
}
function participantSnapshot(p: import("../types/participants").Participant) {
  return {
    id: p.id,
    username: p.username,
    displayName: p.displayName,
    serverNickname: p.serverNickname,
    tag: p.tag,
    roleIds: p.roleIds,
  };
}

function snapshotDynamic(
  meeting: MeetingData,
  frozen: Frozen,
): GenerationContextCheckpoint {
  const participants = Array.from(
    meeting.participants.values(),
    participantSnapshot,
  );
  const roles = meeting.guild.roles
    .valueOf()
    .filter((role) => isMentionableRole(role, meeting.guildId))
    .map((role) => ({ id: role.id, name: role.name }));
  return generationContextSchema.parse({
    schemaVersion: 1,
    kind: "generation_context",
    capture: frozen.capture,
    capturedAt: new Date().toISOString(),
    completion: completionSnapshot(meeting),
    captureIncomplete:
      hasMaterialAudioLoss(captureLossDiagnostics(meeting.audioData)) ||
      undefined,
    ...(config.storage.notesFinishFunction && meeting.finishing
      ? {
          closeInput: {
            // Participant metadata on the history row can evolve independently of the strict checkpoint format.
            chatEntries: meeting.chatLog.map((entry) => ({
              ...entry,
              user: participantSnapshot(entry.user),
            })),
            noticeMessageIds: meeting.messagesToDelete ?? [],
            limitNoticeAlreadySent: Boolean(
              meeting.recordingLimitNotice?.message ||
              meeting.recordingLimitNotice?.pending ||
              meeting.recordingLimitNotice?.deliveryUnknown,
            ),
          },
        }
      : {}),
    creatorId: meeting.creator.id,
    ...recordingPromptLabels(meeting),
    botNames: getBotNameVariants(
      meeting.guild.members.me,
      meeting.guild.client.user,
    ),
    tags: [...(meeting.tags ?? [])],
    participants,
    attendance: [...meeting.attendance],
    mentionableRoles: roles,
    promptVisibleRoleIds: selectRolesForPrompt(roles, participants).map(
      (role) => role.id,
    ),
    participantRoster:
      formatParticipantRoster(
        participants,
        new Map(roles.map((role) => [role.id, role.name])),
      ) ?? "No participant roster captured.",
    roleRoster: formatRoleRoster(roles, participants),
    chatContext:
      formatChatLogForPrompt({
        chatLog: meeting.chatLog,
        runtimeConfig:
          frozen.settings.availability === "available" && meeting.runtimeConfig
            ? {
                ...meeting.runtimeConfig,
                visionCaptions: frozen.settings.value.visionCaptions,
              }
            : undefined,
      }) ?? "",
    settings: frozen.settings,
    context: frozen.context,
    prompts: frozen.prompts,
    recentMeetingNames: frozen.recentMeetingNames,
  });
}
function enqueue(
  meeting: MeetingData,
  frozen: Frozen,
  kind: "context" | "transcription_delta",
  payload: unknown,
) {
  const bytes = Buffer.from(JSON.stringify(payload));
  const accepted = meeting.recordingCapture?.queueContent({
    kind,
    sourceId: kind,
    sequence: frozen.sequence++,
    contentType: "application/json",
    coverage: { kind: "unknown" },
    bytes,
    checksumSha256: createHash("sha256").update(bytes).digest("hex"),
  });
  if (accepted === false && frozen.rejections.size) {
    frozen.rejectionEvidenceIncomplete = true;
    console.error("Speech rejection review checkpoint was not accepted.");
  }
  return accepted === true;
}
export function checkpointRecordingContext(meeting: MeetingData): boolean {
  const frozen = snapshots.get(meeting);
  if (!frozen || !meeting.recordingCapture) return false;
  return enqueue(meeting, frozen, "context", snapshotDynamic(meeting, frozen));
}
function selectFile(file: AudioFileData) {
  const selected = resolveAudioFileTranscript(file);
  return {
    file,
    text: selected.text,
    correspondence: copyCorrespondence(selected.correspondence),
    revision: file.fastTranscripts?.length ?? 0,
  };
}
function selectSettledFiles(files: readonly AudioFileData[]) {
  // Let the remote finisher retry failed snippets from their saved PCM.
  const retryFromCheckpoint = Boolean(config.storage.notesFinishFunction);
  return files
    .filter(
      (file) =>
        !file.processing && !(retryFromCheckpoint && file.transcriptionFailed),
    )
    .map(selectFile);
}
function snapshotEntries(
  meeting: MeetingData,
  selected: ReturnType<typeof selectFile>[],
  completedAt: string,
): CompletedTranscriptionCheckpoint["entries"] {
  return selected.flatMap(({ file, text, correspondence, revision }) =>
    !text
      ? []
      : [
          {
            sourceId: `${file.source === "bot" || file.source === "chat_tts" ? "bot" : "user"}:${file.userId}`,
            userId: file.userId,
            source: file.source ?? "voice",
            timestamp: file.timestamp,
            text,
            correspondence: copyCorrespondence(correspondence),
            speakerLabel: formatParticipantLabel(
              meeting.participants.get(file.userId),
              { includeUsername: true, fallbackName: file.userId },
            ),
            completedAt,
            revision,
          },
        ],
  );
}
function snapshotOmissions(selected: ReturnType<typeof selectFile>[]) {
  const values = selected
    .filter((item) => !item.text && item.correspondence)
    .map((item) => item.correspondence);
  return values.length ? combineCorrespondence(values) : undefined;
}
function stageSettledFiles(
  frozen: Frozen,
  selected: ReturnType<typeof selectFile>[],
): void {
  for (const item of selected) {
    if (
      (item.text || item.correspondence) &&
      !frozen.checkpointedFiles.has(item.file) &&
      !frozen.pendingFiles.has(item.file)
    ) {
      frozen.pendingFiles.set(item.file, item);
    }
  }
}

/** Freeze pending settled data before asynchronous compilation can change it. */
export function guardRecordingFinalization(meeting: MeetingData): void {
  const frozen = snapshots.get(meeting);
  if (frozen?.phase !== "capturing") return;
  stageSettledFiles(frozen, selectSettledFiles(meeting.audioData.audioFiles));
  frozen.phase = "finalizing";
}
/** Called at the exact synchronous selection boundary before asynchronous cleanup. */
export function captureRecordingTranscriptScope(
  meeting: MeetingData,
  files: readonly AudioFileData[],
): void {
  const frozen = snapshots.get(meeting);
  if (!frozen || frozen.phase === "finalized") return;
  const selected = files.map((file) => ({
    file,
    ...resolveAudioFileTranscript(file),
  }));
  frozen.aggregate = {
    files: new Map(selected.map((item) => [item.file, item.text])),
    correspondence: combineCorrespondence(
      selected
        .filter(
          (item) => item.text || (!item.file.processing && item.correspondence),
        )
        .map((item) => item.correspondence),
    ),
  };
}
/** Supplemental evidence is sticky and never widens acknowledged aggregate scope. */
function markSupplementalTranscriptEntries(
  frozen: Frozen,
  selected: ReturnType<typeof selectFile>[],
) {
  const aggregate = frozen.aggregate;
  const supplemental =
    aggregate &&
    selected.some(
      (item) =>
        item.text &&
        (!aggregate.files.has(item.file) ||
          aggregate.files.get(item.file) !== item.text),
    );
  if (
    supplemental &&
    frozen.processing &&
    !frozen.processing.supplementalEntries
  )
    frozen.processing = { ...frozen.processing, supplementalEntries: true };
}
/** Preserve actual admission decisions, never inferred empty transcript results. */
export function recordSpeechRejection(
  meeting: MeetingData,
  snippet: Pick<AudioSnippet, "userId" | "timestamp" | "pcmSpans">,
  coverage: SpeechCoverage,
  phase: SpeechPhase,
): void {
  const frozen = snapshots.get(meeting);
  try {
    if (!frozen || !meeting.recordingCapture)
      throw Error("checkpoint_unavailable");
    if (meeting.runtimeConfig?.transcription.speechDetectionMode !== "enforce")
      throw Error("mode_unavailable");
    const id = createHash("sha256")
      .update(
        JSON.stringify([
          frozen.capture.meetingId,
          snippet.userId,
          snippet.timestamp,
          phase,
          coverage.pcmSha256,
          coverage.policyFingerprint,
          snippet.pcmSpans,
        ]),
      )
      .digest("hex");
    if (!frozen.rejections.has(id)) {
      const receipt = speechRejectionSchema.parse({
        id,
        mode: "enforce",
        decision: "non_speech",
        phase,
        decidedAt: new Date().toISOString(),
        userId: snippet.userId,
        snippetTimestamp: snippet.timestamp,
        ...coverage,
        spans: snippet.pcmSpans,
        outcome: "request_skipped",
      });
      frozen.rejections.set(id, receipt);
    }
    checkpointCompletedTranscription(meeting, undefined, []);
  } catch {
    if (frozen) frozen.rejectionEvidenceIncomplete = true;
    console.error("Speech rejection review evidence unavailable.");
    try {
      checkpointCompletedTranscription(meeting, undefined, []);
    } catch {
      /* Recording must continue. */
    }
  }
}

function changedSpeechRejections(meeting: MeetingData, frozen: Frozen) {
  return Array.from(frozen.rejections.values(), (receipt) => {
    const file = meeting.audioData.audioFiles.find(
      (f) =>
        f.userId === receipt.userId && f.timestamp === receipt.snippetTimestamp,
    );
    const outcome =
      file?.finalSpeechRejection?.pcmSha256 === receipt.pcmSha256
        ? "final_omission"
        : file && resolveAudioFileTranscript(file).text?.trim()
          ? "transcript_present"
          : "request_skipped";
    return { ...receipt, outcome };
  }).filter(
    ({ id, outcome }) =>
      frozen.checkpointedRejectionOutcomes.get(id) !== outcome,
  );
}

function queueTranscriptDelta(
  meeting: MeetingData,
  frozen: Frozen,
  pending: ReturnType<typeof selectFile>[],
): void {
  const speechRejections = changedSpeechRejections(meeting, frozen);
  const processingChanged = frozen.processing !== frozen.checkpointedProcessing;
  const rejectionEvidenceChanged =
    frozen.rejectionEvidenceIncomplete !==
      frozen.checkpointedRejectionEvidenceIncomplete ||
    speechRejections.length > 0;
  if (!pending.length && !processingChanged && !rejectionEvidenceChanged)
    return;

  const capturedAt = new Date().toISOString();
  const payload = completedTranscriptionSchema.parse({
    schemaVersion: 1,
    kind: "completed_transcription",
    speechRejections: rejectionEvidenceChanged ? speechRejections : undefined,
    speechRejectionEvidenceIncomplete: rejectionEvidenceChanged
      ? frozen.rejectionEvidenceIncomplete
      : undefined,
    processing: processingChanged ? frozen.processing : undefined,
    capture: frozen.capture,
    capturedAt,
    entries: snapshotEntries(meeting, pending, capturedAt),
    omitted: snapshotOmissions(pending),
  });
  checkpointRecordingContext(meeting);
  if (!enqueue(meeting, frozen, "transcription_delta", payload)) return;
  for (const { file } of pending) {
    frozen.checkpointedFiles.add(file);
    frozen.pendingFiles.delete(file);
  }
  frozen.checkpointedProcessing = frozen.processing;
  for (const { id, outcome } of payload.speechRejections ?? [])
    frozen.checkpointedRejectionOutcomes.set(id, outcome);
  frozen.checkpointedRejectionEvidenceIncomplete =
    payload.speechRejectionEvidenceIncomplete ??
    frozen.checkpointedRejectionEvidenceIncomplete;
  queueLiveDescriptionSpeech(meeting, payload.entries);
}

function queueLiveDescriptionSpeech(
  meeting: MeetingData,
  entries: Parameters<typeof recordLiveDescriptionSpeech>[1],
) {
  try {
    recordLiveDescriptionSpeech(meeting, entries);
  } catch {
    console.warn("Live meeting description buffering failed", {
      meetingId: meeting.meetingId,
    });
  }
}

export function checkpointCompletedTranscription(
  meeting: MeetingData,
  processing?: CompletedTranscriptionCheckpoint["processing"],
  files: readonly AudioFileData[] = meeting.audioData.audioFiles,
): void {
  const frozen = snapshots.get(meeting);
  if (!frozen || !frozen.capture.requested.transcribeMeeting) return;

  if (processing && !frozen.processing) {
    frozen.processing = {
      ...processing,
      finalPass: PRE_SIMPLIFICATION_WORKER_FIELDS.completedFinalPass,
      correspondence: copyCorrespondence(frozen.aggregate?.correspondence),
    };
    frozen.phase = "finalized";
  }
  // Normal settlement calls pass just the newly settled file. Calls at close
  // can catch any settled evidence that the publisher previously refused.
  const selected = selectSettledFiles(
    processing
      ? files
      : files.filter((file) => !frozen.checkpointedFiles.has(file)),
  );
  stageSettledFiles(frozen, selected);
  const pending = [...frozen.pendingFiles.values()];
  markSupplementalTranscriptEntries(frozen, processing ? selected : pending);
  queueTranscriptDelta(meeting, frozen, pending);
}

async function capturePrompts(
  frozen: Frozen,
  names: Array<[keyof Frozen["prompts"], string]>,
  label: string,
) {
  await Promise.all(
    names.map(async ([role, name]) => {
      try {
        frozen.prompts[role] = {
          availability: "available",
          value: await snapshotRecordingPrompt(name, label),
        };
      } catch {
        frozen.prompts[role] = { availability: "unavailable" };
      }
    }),
  );
}
async function captureContext(
  meeting: MeetingData,
  frozen: Frozen,
  effective: SavedRecordingSettings,
  signal: AbortSignal,
) {
  const result = await collectMeetingContext(
    meeting,
    effective.notes.enableMemory,
    { signal, strict: true, memoryDepth: effective.notes.memoryDepth },
  );
  const data = result.data;
  frozen.context = {
    availability: result.availability,
    meetingContext: data.meetingContext,
    serverContext: data.serverContext,
    channelContext: data.channelContext,
    recentMeetings: (data.recentMeetings ?? []).map((row) => ({
      timestamp: row.timestamp,
      context: row.context,
      notes: row.notes,
    })),
    dictionaryEntries: (data.dictionaryEntries ?? []).map((item) => ({
      term: item.term,
      definition: item.definition,
      updatedAt: item.updatedAt,
    })),
    transcriptionFormattedContext: formatContextForPrompt(
      data,
      "transcription",
      effective.notes.maxContextLength,
    ),
    transcriptionMaxContextLength: effective.notes.maxContextLength,
    formattedContext: formatContextForPrompt(
      data,
      "notes",
      effective.notes.maxContextLength,
    ),
  };
  if (frozen.capture.requested.generateNotes) {
    try {
      frozen.recentMeetingNames = {
        availability: "available",
        value: await listRecentMeetingNamesForPrompt({
          guildId: meeting.guildId,
          excludeMeetingId: meeting.meetingId,
          signal,
        }),
      };
    } catch {
      frozen.recentMeetingNames = { availability: "unavailable" };
    }
  }
}
/** The actual bounded lookup promise is exposed to R3; capture never awaits it. */
function initialContextValue(meeting: MeetingData) {
  return meeting.meetingContext;
}
export function startRecordingContentCheckpoint(meeting: MeetingData): void {
  if (
    snapshots.has(meeting) ||
    !meeting.recordingCapture ||
    !meeting.ownershipSignal
  )
    return;
  const frozen: Frozen = {
    capture: provenance(meeting),
    rejections: new Map(),
    rejectionEvidenceIncomplete: false,
    sequence: 0,
    phase: "capturing",
    checkpointedFiles: new WeakSet(),
    pendingFiles: new Map(),
    checkpointedRejectionOutcomes: new Map(),
    checkpointedRejectionEvidenceIncomplete: false,
    settings: { availability: "unavailable" },
    prompts: {},
    recentMeetingNames: { availability: "unavailable" },
    context: {
      availability: "unavailable",
      meetingContext: initialContextValue(meeting),
      recentMeetings: [],
      dictionaryEntries: [],
      formattedContext: "",
    },
  };
  snapshots.set(meeting, frozen);
  const names: Array<[keyof Frozen["prompts"], string]> = [];
  let effective: SavedRecordingSettings;
  try {
    effective = settings(meeting);
    frozen.settings = { availability: "available", value: effective };
  } catch {
    checkpointRecordingContext(meeting);
    return;
  }
  if (frozen.capture.requested.transcribeMeeting) {
    frozen.prompts.transcription =
      PRE_SIMPLIFICATION_WORKER_FIELDS.transcriptionPrompt(
        config.langfuse.promptLabel,
      );
    if (effective.premiumTranscription.cleanupEnabled)
      names.push(["cleanup", config.langfuse.transcriptionCleanupPromptName]);
    if (frozen.capture.requested.generateNotes) {
      names.push(
        [
          "notes",
          effective.notes.longStoryTestMode
            ? config.langfuse.notesLongStoryPromptName
            : effective.notes.contextTestMode
              ? config.langfuse.notesContextTestPromptName
              : config.langfuse.notesPromptName,
        ],
        ["summary", config.langfuse.meetingSummaryPromptName],
      );
    }
  }
  for (const [role] of names)
    frozen.prompts[role] = { availability: "unavailable" };
  checkpointRecordingContext(meeting);
  const signal = AbortSignal.any([
    meeting.ownershipSignal,
    AbortSignal.timeout(5000),
  ]);
  meeting.recordingContentTask = Promise.allSettled([
    captureContext(meeting, frozen, effective, signal),
    capturePrompts(frozen, names, config.langfuse.promptLabel),
  ])
    .then(() => {
      if (!meeting.ownershipSignal?.aborted)
        checkpointRecordingContext(meeting);
    })
    .catch(() => {
      /* Initial explicit unavailable snapshot remains canonical. */
    });
}
