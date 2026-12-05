import { persistSnippetSpeakerTrack } from "./services/audioPersistenceService";
export {
  openOutputFile,
  getMeetingOutputCompletion,
  closeOutputFile,
  closeFailedInitializationOutput,
  buildMixedAudio,
} from "./services/audioPersistenceService";
import {
  getAudioBytes,
  getTranscriptionTiming,
  shouldSkipByNoiseGate,
  getOrCreateAudioFileData,
  runFastTranscription,
  canReuseFastTranscript,
  appendSnippetPcm,
} from "./services/audioSnippetService";
import {
  resolveSpeakerLabel,
  warnMissingSnippetStart,
} from "./services/recordingSpeakerService";
import type {
  PcmSpan,
  TranscriptCorrespondence,
} from "./types/transcriptCorrespondence";
import { copyCorrespondence } from "./utils/transcriptCorrespondence";
import { handleRecordingCaptureFailure } from "./services/recordingCaptureFailure";
import {
  getMeetingProcessingSignal,
  runMeetingProcessingEffect,
} from "./services/meetingProcessingLifetime";
import {
  startRecordingContentCheckpoint,
  checkpointCompletedTranscription,
  checkpointRecordingContext,
} from "./services/recordingContentService";
import { createRecordingCheckpointCapture } from "./services/recordingCheckpointCapture";
import { appendMeetingCheckpointArtifacts } from "./services/recordingCheckpointService";
import {
  recordSpeechCapturedAudio,
  recordSpeechSnippetOutcome,
} from "./metrics";
import {
  BYTES_PER_SAMPLE,
  CHANNELS,
  FRAME_SIZE,
  RECORD_SAMPLE_RATE,
} from "./constants";
import type { AudioFileData, AudioSnippet, SpeakerState } from "./types/audio";
import { MeetingData } from "./types/meeting-data";
import {
  EndBehaviorType,
  VoiceConnectionStatus,
  type VoiceReceiver,
} from "@discordjs/voice";
import { OpusDiagnosticDecoder } from "./utils/opusDiagnosticDecoder";
import {
  DaveLossTiming,
  OPUS_MAX_PACKET_MS,
  type DaveLossTimingSummary,
  type VoicePacketTiming,
} from "./utils/daveLossTiming";
import { closeCaptureStream } from "./services/captureStreamSettlementService";
export { waitForCaptureStreamSettlement } from "./services/captureStreamSettlementService";
import { Readable } from "node:stream";
import { transcribeSnippet } from "./services/transcriptionService";
import { speechAdmissionMetadata } from "./services/transcriptionInputService";
import { formatParticipantLabel } from "./utils/participants";
import path from "node:path";
import { maybeRespondLive } from "./liveVoice";
import { getMeetingTempDir } from "./services/tempFileService";
import { config } from "./services/configService";
import {
  AUDIO_LOSS_WARNING_MS,
  markCaptureIncomplete,
} from "./utils/captureIncomplete";

function generateNewSnippet(userId: string, timestamp?: number): AudioSnippet {
  return {
    chunks: [],
    audioBytes: 0,
    timestamp: timestamp ?? Date.now(),
    userId,
    fastRevision: 0,
    fastTranscribed: false,
  };
}

type SnippetProcessingOptions = {
  forceTranscribe?: boolean;
  skipLiveVoice?: boolean;
};

type SnippetTimers = {
  fast?: NodeJS.Timeout;
  slow?: NodeJS.Timeout;
};

type OpusDecoder = OpusDiagnosticDecoder;

type VoiceSubscriptionState = {
  opusStream: Readable;
  decoder: OpusDecoder;
  decodedStream: Readable;
  ownedListenerCleanups: Map<Readable, (() => void)[]>;
  lastPcmAt?: number;
  decoderErrorCount: number;
  consecutiveNoPcmEvents: number;
  lastNoPcmAt?: number;
  resubscribeTimer?: ReturnType<typeof setTimeout>;
  suppressResubscribe?: boolean;
};

const RESUBSCRIBE_DELAY_MS = 250;
const NO_PCM_MIN_DURATION_MS = 800;
const NO_PCM_RESUBSCRIBE_THRESHOLD = 2;
const NO_PCM_RESUBSCRIBE_WINDOW_MS = 60_000;

const voiceSubscriptions = new WeakMap<
  MeetingData,
  Map<string, VoiceSubscriptionState>
>();

const daveTimingByMeeting = new WeakMap<MeetingData, DaveLossTimingSummary>();

const daveReceiveLoss = new WeakMap<
  MeetingData,
  {
    pendingPackets: number;
    decryptFailedPackets: number;
    firstDropAgeMs: number;
    lastDropAgeMs: number;
    lastLoggedReset?: object;
  }
>();

function recordDaveDrop(
  meeting: MeetingData,
  kind: "pendingPackets" | "decryptFailedPackets",
) {
  const ageMs = Math.max(0, Date.now() - meeting.startTime.getTime());
  let loss = daveReceiveLoss.get(meeting);
  if (!loss) {
    loss = {
      pendingPackets: 0,
      decryptFailedPackets: 0,
      firstDropAgeMs: ageMs,
      lastDropAgeMs: ageMs,
    };
    daveReceiveLoss.set(meeting, loss);
  }
  loss[kind]++;
  meeting.audioData.daveLossUpperBoundMs =
    (meeting.audioData.daveLossUpperBoundMs ?? 0) + OPUS_MAX_PACKET_MS;
  loss.lastDropAgeMs = ageMs;
  return loss;
}

type VoiceReceiverDiagnostics = NonNullable<
  ReturnType<VoiceReceiver["packetDiagnostics"]["get"]>
>;

function getSpeakerStates(meeting: MeetingData): Map<string, SpeakerState> {
  if (!meeting.audioData.speakerStates) {
    meeting.audioData.speakerStates = new Map();
  }
  return meeting.audioData.speakerStates;
}

function getSpeakerState(
  meeting: MeetingData,
  userId: string,
): SpeakerState | undefined {
  return getSpeakerStates(meeting).get(userId);
}

function getVoiceSubscriptions(
  meeting: MeetingData,
): Map<string, VoiceSubscriptionState> {
  const existing = voiceSubscriptions.get(meeting);
  if (existing) {
    return existing;
  }
  const created = new Map<string, VoiceSubscriptionState>();
  voiceSubscriptions.set(meeting, created);
  return created;
}

function clearVoiceSubscription(
  meeting: MeetingData,
  userId: string,
  expected?: VoiceSubscriptionState,
) {
  const subscriptions = getVoiceSubscriptions(meeting);
  const existing = expected ?? subscriptions.get(userId);
  if (!existing) return;

  existing.suppressResubscribe = true;
  if (existing.resubscribeTimer) clearTimeout(existing.resubscribeTimer);
  existing.resubscribeTimer = undefined;
  if (subscriptions.get(userId) === existing) subscriptions.delete(userId);

  if (
    meeting.connection.receiver.subscriptions.get(userId) ===
    existing.opusStream
  ) {
    meeting.connection.receiver.subscriptions.delete(userId);
  }

  for (const stream of new Set([
    existing.opusStream,
    existing.decoder,
    existing.decodedStream,
  ])) {
    closeCaptureStream(meeting, stream, () => {
      for (const detach of existing.ownedListenerCleanups.get(stream) ?? []) {
        detach();
      }
    });
  }
  existing.ownedListenerCleanups.clear();
}

function scheduleResubscribe(
  meeting: MeetingData,
  userId: string,
  reason: string,
) {
  if (!isCaptureActive(meeting)) return;
  if (!meeting.voiceChannel.members.has(userId)) {
    return;
  }
  const subscriptions = getVoiceSubscriptions(meeting);
  const existing = subscriptions.get(userId);
  if (existing?.resubscribeTimer) {
    return;
  }

  console.log(
    `Scheduling voice resubscribe: meetingId=${meeting.meetingId} reason=${reason}`,
  );

  const timer = setTimeout(() => {
    if (!existing || subscriptions.get(userId) !== existing) return;
    existing.resubscribeTimer = undefined;
    if (existing.suppressResubscribe) return;
    if (!isCaptureActive(meeting)) return;
    if (!meeting.voiceChannel.members.has(userId)) return;
    void runMeetingProcessingEffect(meeting, () =>
      subscribeToUserVoice(meeting, userId),
    ).catch(() => {
      if (
        getMeetingProcessingSignal(meeting).aborted ||
        subscriptions.has(userId)
      )
        return;
      console.warn("Voice subscription replacement failed:", {
        meetingId: meeting.meetingId,
        stage: "resubscribe",
      });
    });
  }, RESUBSCRIBE_DELAY_MS);

  if (existing) {
    existing.resubscribeTimer = timer;
  }
}

function isCaptureIntakeStopped(meeting: MeetingData): boolean {
  return (
    meeting.finishing ||
    meeting.captureAudio === false ||
    meeting.ownershipSignal?.aborted === true
  );
}
function isCaptureActive(meeting: MeetingData): boolean {
  return (
    !isCaptureIntakeStopped(meeting) &&
    meeting.connection.state.status !== VoiceConnectionStatus.Destroyed
  );
}

function markSpeakerStart(meeting: MeetingData, userId: string) {
  const states = getSpeakerStates(meeting);
  const existing = states.get(userId) ?? { active: false };
  states.set(userId, { ...existing, active: true, lastStartMs: Date.now() });
  meeting.audioData.speakerStates = states;
}

function markSpeakerEnd(meeting: MeetingData, userId: string) {
  const states = getSpeakerStates(meeting);
  const existing = states.get(userId) ?? { active: false };
  states.set(userId, { ...existing, active: false, lastEndMs: Date.now() });
  meeting.audioData.speakerStates = states;
}

// Handle snippets based on the user speaking
export function updateSnippetsIfNecessary(
  meeting: MeetingData,
  userId: string,
  options: { startTimestamp?: number } = {},
): void {
  let snippet = meeting.audioData.currentSnippets.get(userId);

  if (!snippet) {
    if (options.startTimestamp === undefined) {
      warnMissingSnippetStart(meeting, userId);
    }
    snippet = generateNewSnippet(userId, options.startTimestamp);
    meeting.audioData.currentSnippets.set(userId, snippet);
  } else {
    const elapsedTime = Date.now() - snippet.timestamp;
    const { maxSnippetMs } = getTranscriptionTiming(meeting);
    if (elapsedTime >= maxSnippetMs) {
      startProcessingSnippet(meeting, userId);
      snippet = generateNewSnippet(userId);
      meeting.audioData.currentSnippets.set(userId, snippet);
    }
  }
}

function recordSlowNoiseGateOmission(
  file: AudioFileData,
  correspondence: TranscriptCorrespondence | undefined,
  fastFinalizationEnabled: boolean,
) {
  if (fastFinalizationEnabled) {
    file.slowTranscript = "";
    file.transcript = "";
    file.transcriptCorrespondence = undefined;
  }
  file.terminalOmission = copyCorrespondence(correspondence);
}

// Start processing a specific user's snippet
export function startProcessingSnippet(
  meeting: MeetingData,
  userId: string,
  options: SnippetProcessingOptions = {},
) {
  const snippet = meeting.audioData.currentSnippets.get(userId);
  if (!snippet) return;

  const finalizationStartedAt = performance.now();
  if (getMeetingProcessingSignal(meeting).aborted) return;
  const speakerWrite = runMeetingProcessingEffect(meeting, () =>
    persistSnippetSpeakerTrack(meeting, snippet),
  );
  snippet.fastRevision = (snippet.fastRevision ?? 0) + 1;

  const audioFileData = getOrCreateAudioFileData(meeting, snippet);
  audioFileData.processing = true;

  const promises: Promise<void>[] = [speakerWrite];
  const inputCorrespondence: TranscriptCorrespondence | undefined =
    snippet.pcmSpans
      ? { kind: "pcm", spans: snippet.pcmSpans.map((span) => ({ ...span })) }
      : undefined;

  const { minSnippetSeconds, fastFinalizationEnabled } =
    getTranscriptionTiming(meeting);
  const duration = getAudioDuration(snippet);
  const hasAudio = snippet.chunks.length > 0;
  const latestFastTranscript =
    audioFileData.fastTranscripts?.[audioFileData.fastTranscripts.length - 1];
  const latestFastText = latestFastTranscript?.text;
  const mode =
    meeting.runtimeConfig?.transcription.speechDetectionMode ?? "off";
  const fastCoversSnippet = canReuseFastTranscript(
    meeting,
    snippet,
    audioFileData,
    latestFastText,
    options.forceTranscribe,
  );
  if (fastCoversSnippet && latestFastText) {
    const participant = meeting.participants?.get(snippet.userId);
    const speakerLabel = participant
      ? formatParticipantLabel(participant, {
          includeUsername: true,
          fallbackName: participant.username ?? snippet.userId,
        })
      : snippet.userId;
    console.log(
      `Fast transcript covers snippet, skipping slow transcription: guildId=${meeting.guildId} channelId=${meeting.channelId} meetingId=${meeting.meetingId} userId=${snippet.userId} speaker=${speakerLabel} duration=${duration.toFixed(2)}s bytes=${getAudioBytes(snippet)}`,
      speechAdmissionMetadata({
        kind: "reused",
        origin: snippet.lastFastSpeechAdmission,
      }),
    );
    audioFileData.transcriptionFailed = false;
    audioFileData.transcript = latestFastText;
    recordSpeechSnippetOutcome({
      mode,
      phase: "slow",
      outcome: "reused",
      audioSeconds: duration,
      durationMs: performance.now() - finalizationStartedAt,
    });
    audioFileData.transcriptCorrespondence = copyCorrespondence(
      latestFastTranscript?.correspondence,
    );
  } else if (
    hasAudio &&
    (duration > minSnippetSeconds || options.forceTranscribe)
  ) {
    if (
      options.forceTranscribe ||
      !shouldSkipByNoiseGate(meeting, snippet, "slow")
    ) {
      promises.push(
        runMeetingProcessingEffect(meeting, () =>
          transcribeSnippet(meeting, snippet, {
            noiseGateMode: "slow",
            reuseTranscript:
              fastFinalizationEnabled &&
              latestFastText &&
              snippet.lastFastSpeechCoverage
                ? {
                    text: latestFastText,
                    coverage: snippet.lastFastSpeechCoverage,
                    origin: snippet.lastFastSpeechAdmission,
                  }
                : undefined,
            speechDetectionBypass: options.forceTranscribe,
            noiseGateEnabledOverride: options.forceTranscribe
              ? false
              : undefined,
            suppressionEnabledOverride: options.forceTranscribe
              ? false
              : undefined,
          })
            .then(async (result) => {
              if (getMeetingProcessingSignal(meeting).aborted) return;
              if (result.status === "failed") {
                audioFileData.transcriptionFailed = true;
                audioFileData.transcriptionQueueRejected =
                  result.reason === "queue_rejected";
                return;
              }
              if (result.status === "skipped") {
                audioFileData.transcriptionFailed = false;
                audioFileData.finalSpeechRejection = result.coverage;
                audioFileData.terminalOmission =
                  copyCorrespondence(inputCorrespondence);
                return;
              }
              const transcription = result.text;
              audioFileData.transcriptionFailed = false;
              audioFileData.slowTranscript = transcription;
              audioFileData.slowCorrespondence =
                copyCorrespondence(inputCorrespondence);
              audioFileData.transcript = transcription;
              audioFileData.transcriptCorrespondence =
                copyCorrespondence(inputCorrespondence);
              if (!transcription.trim())
                audioFileData.terminalOmission =
                  copyCorrespondence(inputCorrespondence);
              if (!options.skipLiveVoice) {
                void runMeetingProcessingEffect(meeting, () =>
                  maybeRespondLive(meeting, {
                    userId: snippet.userId,
                    text: transcription,
                    timestamp: snippet.timestamp,
                  }),
                ).catch(() => {});
              }
            })
            .catch((error) => {
              console.error(
                `Failed to transcribe snippet for user ${snippet.userId}:`,
                error,
              );
            }),
        ),
      );
    } else {
      recordSlowNoiseGateOmission(
        audioFileData,
        inputCorrespondence,
        fastFinalizationEnabled,
      );
    }
  } else {
    audioFileData.terminalOmission = copyCorrespondence(inputCorrespondence);
    const participant = meeting.participants?.get(snippet.userId);
    const speakerLabel = participant
      ? formatParticipantLabel(participant, {
          includeUsername: true,
          fallbackName: participant.username ?? snippet.userId,
        })
      : snippet.userId;
    const audioBytes = getAudioBytes(snippet);
    console.log(
      `Snippet less than minimum transcription length, not transcribing: guildId=${meeting.guildId} channelId=${meeting.channelId} meetingId=${meeting.meetingId} userId=${snippet.userId} speaker=${speakerLabel} duration=${duration.toFixed(2)}s bytes=${audioBytes} timestamp=${snippet.timestamp}`,
    );
  }

  // Audio is now written immediately as it arrives, so we don't need to write it here
  // This prevents duplicate audio and memory buildup for long recordings

  audioFileData.processingPromise = runMeetingProcessingEffect(meeting, () =>
    Promise.all(promises).then(() => {
      audioFileData.processing = false;
      if (!getMeetingProcessingSignal(meeting).aborted)
        checkpointCompletedTranscription(meeting, undefined, [audioFileData]);
    }),
  );

  meeting.audioData.currentSnippets.delete(userId); // Remove snippet after processing
}

function maybeFinalizeSnippetsForInterjection(
  meeting: MeetingData,
  interjectorId: string,
  interjectorSnippet: AudioSnippet,
) {
  const { interjectionEnabled, interjectionMinSpeakerSeconds, slowSilenceMs } =
    getTranscriptionTiming(meeting);
  if (!interjectionEnabled) return;
  if (interjectorSnippet.interjectionTriggered) return;
  const duration = getAudioDuration(interjectorSnippet);
  if (duration < interjectionMinSpeakerSeconds) return;

  interjectorSnippet.interjectionTriggered = true;
  const interjectionStartMs =
    getSpeakerState(meeting, interjectorId)?.lastStartMs ??
    interjectorSnippet.timestamp;

  meeting.audioData.currentSnippets.forEach((snippet, userId) => {
    if (userId === interjectorId) return;
    if (snippet.interjectionForced) return;
    const state = getSpeakerState(meeting, userId);
    if (!state || state.active || !state.lastEndMs) return;
    if (interjectionStartMs < state.lastEndMs) return;
    if (interjectionStartMs - state.lastEndMs > slowSilenceMs) return;
    snippet.interjectionForced = true;
    clearSnippetTimer(meeting, userId);
    startProcessingSnippet(meeting, userId, {
      skipLiveVoice: Boolean(snippet.fastTranscribed),
    });
  });
}

// Set timers to run fast transcription and finalize the snippet after silence
function setSnippetTimer(meeting: MeetingData, userId: string) {
  const currentTimers =
    meeting.audioData.silenceTimers || new Map<string, SnippetTimers>();
  const existing = currentTimers.get(userId) ?? {};

  if (existing.fast) {
    clearTimeout(existing.fast);
  }
  if (existing.slow) {
    clearTimeout(existing.slow);
  }

  const { fastSilenceMs, slowSilenceMs } = getTranscriptionTiming(meeting);

  existing.fast = setTimeout(() => {
    const snippet = meeting.audioData.currentSnippets.get(userId);
    if (!snippet) return;
    runFastTranscription(meeting, snippet);
    const next = currentTimers.get(userId);
    if (next) {
      next.fast = undefined;
    }
  }, fastSilenceMs);

  existing.slow = setTimeout(() => {
    const snippet = meeting.audioData.currentSnippets.get(userId);
    if (!snippet) {
      currentTimers.delete(userId);
      return;
    }
    startProcessingSnippet(meeting, userId, {
      skipLiveVoice: Boolean(snippet.fastTranscribed),
    });
    currentTimers.delete(userId);
  }, slowSilenceMs);

  currentTimers.set(userId, existing);
  meeting.audioData.silenceTimers = currentTimers;
}

export function clearSnippetTimer(meeting: MeetingData, userId: string) {
  const currentTimers =
    meeting.audioData.silenceTimers || new Map<string, SnippetTimers>();
  const existing = currentTimers.get(userId);

  if (existing?.fast) {
    clearTimeout(existing.fast);
  }
  if (existing?.slow) {
    clearTimeout(existing.slow);
  }

  currentTimers.delete(userId);
  meeting.audioData.silenceTimers = currentTimers;
}

// Subscribe to a user's voice stream and handle the audio data
export async function subscribeToUserVoice(
  meeting: MeetingData,
  userId: string,
) {
  if (!isCaptureActive(meeting)) return;

  clearVoiceSubscription(meeting, userId);

  let createdOpusStream: Readable | undefined;
  let createdState: VoiceSubscriptionState | undefined;
  try {
    const opusStream = meeting.connection.receiver.subscribe(userId, {
      end: {
        behavior: EndBehaviorType.Manual,
      },
    });
    createdOpusStream = opusStream;

    let timingSummary = daveTimingByMeeting.get(meeting);
    if (!timingSummary) {
      timingSummary = {
        adjacentDecodedPacketDurationCounts: {},
        rtpEstimateMs: 0,
        rtpEstimatedPackets: 0,
      };
      daveTimingByMeeting.set(meeting, timingSummary);
    }
    const lossTiming = new DaveLossTiming(timingSummary);
    const opusDecoder = new OpusDiagnosticDecoder(
      meeting.connection.receiver,
      { rate: RECORD_SAMPLE_RATE, channels: CHANNELS, frameSize: FRAME_SIZE },
      (rtp, samples) => {
        if (isCaptureActive(meeting) && !meeting.ownershipSignal?.aborted)
          lossTiming.decoded(rtp, samples * (48_000 / RECORD_SAMPLE_RATE));
      },
    );

    const subscriptions = getVoiceSubscriptions(meeting);
    const subscriptionState: VoiceSubscriptionState = {
      opusStream,
      decoder: opusDecoder,
      decodedStream: opusStream,
      ownedListenerCleanups: new Map(),
      decoderErrorCount: 0,
      consecutiveNoPcmEvents: 0,
    };

    subscriptions.set(userId, subscriptionState);
    createdState = subscriptionState;
    meeting.captureStartedAt ??= new Date();
    ensureRecordingCheckpointCapture(meeting);

    // Prevent decoder errors (often caused by malformed or partial packets) from crashing the process.
    const onDecoderError = (err: Error) => {
      if (subscriptionState.suppressResubscribe) return;
      if (isCaptureActive(meeting)) {
        markCaptureIncomplete(meeting, "opus-decoder-error");
      }
      subscriptionState.decoderErrorCount += 1;
      console.warn(
        `Opus decoder error: meetingId=${meeting.meetingId} message=${err.message} errors=${subscriptionState.decoderErrorCount} ${opusDecoder.formatFailureDiagnostics()}`,
      );
      scheduleResubscribe(meeting, userId, "decoder-error");
    };
    opusDecoder.on("error", onDecoderError);
    subscriptionState.ownedListenerCleanups.set(opusDecoder, [
      () => opusDecoder.removeListener("error", onDecoderError),
    ]);

    // Prism's Opus stream can also emit errors; guard those too.
    const onOpusError = (err: Error) => {
      if (subscriptionState.suppressResubscribe) return;
      if (isCaptureActive(meeting)) {
        markCaptureIncomplete(meeting, "opus-stream-error");
      }
      console.warn(
        `Opus stream error: meetingId=${meeting.meetingId} message=${err.message}`,
      );
      scheduleResubscribe(meeting, userId, "opus-stream-error");
    };
    opusStream.on("error", onOpusError);
    const onDavePendingInput = (
      diagnostics?: VoiceReceiverDiagnostics,
      reset?: object,
      rtp?: VoicePacketTiming,
    ) => {
      if (subscriptionState.suppressResubscribe || !isCaptureActive(meeting))
        return;
      const loss = recordDaveDrop(meeting, "pendingPackets");
      lossTiming.drop(rtp);
      if (!diagnostics || !reset || loss.lastLoggedReset === reset) return;
      loss.lastLoggedReset = reset;
      console.warn(
        `DAVE pending input ${JSON.stringify({
          meetingId: meeting.meetingId,
          meetingAgeMs: loss.lastDropAgeMs,
          ...diagnostics,
        })}`,
      );
    };
    const onDaveDecryptDrop = (rtp?: VoicePacketTiming) => {
      if (subscriptionState.suppressResubscribe || !isCaptureActive(meeting))
        return;
      recordDaveDrop(meeting, "decryptFailedPackets");
      lossTiming.drop(rtp);
    };
    opusStream.on("davePendingInput", onDavePendingInput);
    opusStream.on("daveDecryptDrop", onDaveDecryptDrop);
    const opusListenerCleanups = [
      () => opusStream.removeListener("error", onOpusError),
      () => opusStream.removeListener("davePendingInput", onDavePendingInput),
      () => opusStream.removeListener("daveDecryptDrop", onDaveDecryptDrop),
    ];
    subscriptionState.ownedListenerCleanups.set(
      opusStream,
      opusListenerCleanups,
    );

    const decodedStream = opusStream.pipe(opusDecoder);
    subscriptionState.decodedStream = decodedStream;

    const onDecodedError = (err: Error) => {
      if (subscriptionState.suppressResubscribe) return;
      if (isCaptureActive(meeting)) {
        markCaptureIncomplete(meeting, "decoded-stream-error");
      }
      console.warn(
        `Decoded stream error: meetingId=${meeting.meetingId} message=${err.message}`,
      );
      scheduleResubscribe(meeting, userId, "decoded-stream-error");
    };
    decodedStream.on("error", onDecodedError);
    const decodedListenerCleanups =
      subscriptionState.ownedListenerCleanups.get(decodedStream) ?? [];
    decodedListenerCleanups.push(() =>
      decodedStream.removeListener("error", onDecodedError),
    );
    subscriptionState.ownedListenerCleanups.set(
      decodedStream,
      decodedListenerCleanups,
    );

    const onOpusClose = () => {
      if (subscriptionState.suppressResubscribe) return;
      scheduleResubscribe(meeting, userId, "opus-stream-close");
    };
    opusStream.on("close", onOpusClose);
    opusListenerCleanups.push(() =>
      opusStream.removeListener("close", onOpusClose),
    );

    const onOpusEnd = () => {
      if (subscriptionState.suppressResubscribe) return;
      scheduleResubscribe(meeting, userId, "opus-stream-end");
    };
    opusStream.on("end", onOpusEnd);
    opusListenerCleanups.push(() =>
      opusStream.removeListener("end", onOpusEnd),
    );

    const onPcmData = (chunk: Buffer) => {
      if (subscriptionState.suppressResubscribe) return;
      if (!isCaptureActive(meeting) || meeting.ownershipSignal?.aborted) return;
      let acceptedSpan: PcmSpan | undefined;
      if (
        meeting.recordingCapture &&
        !meeting.recordingCapture.push(
          `user:${userId}`,
          chunk,
          Date.now(),
          (span) => {
            acceptedSpan = span;
          },
        )
      )
        return;
      recordSpeechCapturedAudio({
        mode: meeting.runtimeConfig?.transcription.speechDetectionMode ?? "off",
        audioSeconds:
          chunk.length / (RECORD_SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE),
      });
      subscriptionState.lastPcmAt = Date.now();
      subscriptionState.consecutiveNoPcmEvents = 0;
      subscriptionState.lastNoPcmAt = undefined;

      // Immediately write audio to the output stream to prevent memory buildup
      // This ensures audio is saved even for very long recordings
      if (meeting.audioData.audioPassThrough) {
        meeting.audioData.audioPassThrough.write(chunk, (err) => {
          if (err) {
            console.error(
              `Error writing audio chunk from user ${userId}:`,
              err,
            );
          }
        });
      }

      // Still maintain snippets for transcription purposes
      // These will be processed and cleared when user stops speaking or after 60 seconds
      const state = getSpeakerState(meeting, userId);
      updateSnippetsIfNecessary(meeting, userId, {
        startTimestamp: state?.lastStartMs,
      });

      const snippet = meeting.audioData.currentSnippets.get(userId);
      if (snippet) {
        appendSnippetPcm(snippet, chunk, acceptedSpan);
        maybeFinalizeSnippetsForInterjection(meeting, userId, snippet);
      }
    };
    decodedStream.on("data", onPcmData);
    decodedListenerCleanups.push(() =>
      decodedStream.removeListener("data", onPcmData),
    );
  } catch (error) {
    const current = getVoiceSubscriptions(meeting).get(userId);
    const ownsAttempt = createdState ? current === createdState : !current;
    if (ownsAttempt && isCaptureActive(meeting)) {
      markCaptureIncomplete(meeting, "voice-subscribe-failed");
    }
    if (createdState) {
      clearVoiceSubscription(meeting, userId, createdState);
    } else if (createdOpusStream) {
      if (
        meeting.connection.receiver.subscriptions.get(userId) ===
        createdOpusStream
      ) {
        meeting.connection.receiver.subscriptions.delete(userId);
      }
      closeCaptureStream(meeting, createdOpusStream, () => {});
    }
    throw error;
  }
}

export function userStartTalking(meeting: MeetingData, userId: string) {
  if (isCaptureIntakeStopped(meeting)) return;
  markSpeakerStart(meeting, userId);
  clearSnippetTimer(meeting, userId);
}

export function userStopTalking(meeting: MeetingData, userId: string) {
  if (isCaptureIntakeStopped(meeting)) return;
  finishSpeakerTurn(meeting, userId);
}
function finishSpeakerTurn(meeting: MeetingData, userId: string) {
  markSpeakerEnd(meeting, userId);
  const pending = meeting.liveVoiceCommandPending;
  if (pending && pending.expiresAt > Date.now() && pending.userId === userId) {
    clearSnippetTimer(meeting, userId);
    startProcessingSnippet(meeting, userId, { forceTranscribe: true });
    return;
  }
  const snippet = meeting.audioData.currentSnippets.get(userId);
  if (!snippet) {
    const state = getSpeakerState(meeting, userId);
    const speakerLabel = resolveSpeakerLabel(meeting, userId);
    const durationMs =
      state?.lastStartMs && state.lastEndMs
        ? Math.max(0, state.lastEndMs - state.lastStartMs)
        : 0;
    // A sustained no-PCM turn is diagnosed, never latched as lost capture: the speaking
    // event fires before the subscription, payload-type, RTP version and DAVE decrypt
    // guards, so it also covers users never subscribed to and DAVE transitions.
    const sustainedNoPcm = durationMs >= NO_PCM_MIN_DURATION_MS;
    const subscription = getVoiceSubscriptions(meeting).get(userId);
    const now = Date.now();
    const lastPcmAgoMs = subscription?.lastPcmAt
      ? Math.max(0, now - subscription.lastPcmAt)
      : undefined;
    if (subscription) {
      if (
        subscription.lastNoPcmAt &&
        now - subscription.lastNoPcmAt > NO_PCM_RESUBSCRIBE_WINDOW_MS
      ) {
        subscription.consecutiveNoPcmEvents = 0;
      }
      subscription.lastNoPcmAt = now;
      subscription.consecutiveNoPcmEvents += 1;
      if (
        sustainedNoPcm &&
        subscription.consecutiveNoPcmEvents >= NO_PCM_RESUBSCRIBE_THRESHOLD
      ) {
        scheduleResubscribe(meeting, userId, "no-pcm");
        subscription.consecutiveNoPcmEvents = 0;
        subscription.lastNoPcmAt = undefined;
      }
    }
    console.log(
      `Speaking event ended with no PCM frames: guildId=${meeting.guildId} channelId=${meeting.channelId} meetingId=${meeting.meetingId} userId=${userId} speaker=${speakerLabel} durationMs=${durationMs} sustainedNoPcm=${sustainedNoPcm} lastPcmAgoMs=${lastPcmAgoMs ?? "unknown"}`,
    );
    return;
  }
  setSnippetTimer(meeting, userId);
}

export async function waitForFinishProcessing(meeting: MeetingData) {
  await Promise.all(
    meeting.audioData.audioFiles.map((fileData) => fileData.processingPromise),
  );
}

export async function waitForAudioOnlyFinishProcessing(meeting: MeetingData) {
  // Audio is now written in real-time, so this just ensures all metadata is updated
  // Keeping this function for compatibility but it essentially returns immediately
  await Promise.all(
    meeting.audioData.audioFiles.map(
      (fileData) => fileData.audioOnlyProcessingPromise || Promise.resolve(),
    ),
  );
}

function getAudioDuration(audio: AudioSnippet): number {
  return (
    getAudioBytes(audio) / (RECORD_SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE)
  );
}

export function unsubscribeToVoiceUponLeaving(
  meeting: MeetingData,
  userId: string,
) {
  clearVoiceSubscription(meeting, userId);
}

/** Called only after actual receiver attachment, never from reservation time. */
export function ensureRecordingCheckpointCapture(meeting: MeetingData): void {
  if (
    meeting.recordingCapture ||
    // Close retires and detaches the capture; a late subscription must not open another.
    meeting.finishing ||
    !meeting.captureStartedAt ||
    !meeting.reservation ||
    meeting.reservation.sessionMode !== "meeting" ||
    !meeting.ownershipSignal ||
    meeting.ownershipSignal.aborted
  )
    return;
  meeting.recordingCaptureState = {
    kind: "capturing",
    startedAt: meeting.captureStartedAt.toISOString(),
  };
  meeting.recordingCapture = createRecordingCheckpointCapture({
    directory: path.join(getMeetingTempDir(meeting), "checkpoints"),
    remoteOnly: Boolean(config.storage.notesFinishFunction),
    startedAt: meeting.captureStartedAt.getTime(),
    signal: meeting.ownershipSignal,
    commit: async (artifacts, signal) => {
      if (artifacts.some((artifact) => artifact.kind === "audio"))
        checkpointRecordingContext(meeting);
      return (
        (await appendMeetingCheckpointArtifacts(meeting, artifacts, signal))
          .kind === "committed"
      );
    },
    stopCapture: (reason, diagnosis) =>
      handleRecordingCaptureFailure(
        meeting,
        reason,
        () => stopRecordingCapture(meeting, "interrupted"),
        diagnosis,
      ),
  });
  startRecordingContentCheckpoint(meeting);
}

/** Synchronous receiver detachment precedes messaging, storage and expensive finalization. */
export function stopRecordingCapture(
  meeting: MeetingData,
  disposition: "complete" | "interrupted" = "complete",
) {
  meeting.captureAudio = false;
  meeting.recordBotAudio = false;
  for (const id of getVoiceSubscriptions(meeting).keys())
    clearVoiceSubscription(meeting, id);
  meeting.ttsQueue?.stopAndClear();
  const timing = daveTimingByMeeting.get(meeting);
  daveTimingByMeeting.delete(meeting);
  const loss = daveReceiveLoss.get(meeting);
  if (timing || loss) {
    daveReceiveLoss.delete(meeting);
    const audioUpperBoundMs = meeting.audioData.daveLossUpperBoundMs ?? 0;
    const pendingPackets = loss?.pendingPackets ?? 0;
    const decryptFailedPackets = loss?.decryptFailedPackets ?? 0;
    const message = `DAVE receive loss summary ${JSON.stringify({
      meetingId: meeting.meetingId,
      pendingPackets,
      decryptFailedPackets,
      audioUpperBoundMs,
      ...timing,
      rtpUnknownPackets:
        pendingPackets +
        decryptFailedPackets -
        (timing?.rtpEstimatedPackets ?? 0),
      captureWallMs: meeting.captureStartedAt
        ? Math.max(0, Date.now() - meeting.captureStartedAt.getTime())
        : null,
      belowWarningThreshold: audioUpperBoundMs <= AUDIO_LOSS_WARNING_MS,
      firstDropAgeMs: loss?.firstDropAgeMs,
      lastDropAgeMs: loss?.lastDropAgeMs,
    })}`;
    if (loss) console.warn(message);
    else console.info(message);
  }
  if (
    meeting.recordingCaptureState?.kind === "complete" ||
    meeting.recordingCaptureState?.kind === "interrupted"
  )
    return;
  const endedAt = new Date().toISOString();
  const startedAt = meeting.captureStartedAt?.toISOString() ?? null;
  meeting.recordingCaptureState =
    disposition === "complete" && startedAt
      ? { kind: "complete", startedAt, endedAt }
      : disposition === "complete"
        ? { kind: "not_started" }
        : { kind: "interrupted", startedAt, endedAt, detectedAt: endedAt };
}
