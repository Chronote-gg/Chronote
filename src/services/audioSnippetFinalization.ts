import type {
  AudioFileData,
  AudioSnippet,
  TranscriptVariant,
} from "../types/audio";
import type { MeetingData } from "../types/meeting-data";
import type { TranscriptCorrespondence } from "../types/transcriptCorrespondence";
import type { SpeechDetectionMode } from "../config/speechDetection";
import { persistSnippetSpeakerTrack } from "./audioPersistenceService";
import {
  getAudioBytes,
  getAudioDuration,
  getTranscriptionTiming,
  shouldSkipByNoiseGate,
  getOrCreateAudioFileData,
  canReuseFastTranscript,
} from "./audioSnippetService";
import { resolveSpeakerLabel } from "./recordingSpeakerService";
import { copyCorrespondence } from "../utils/transcriptCorrespondence";
import {
  getMeetingProcessingSignal,
  runMeetingProcessingEffect,
} from "./meetingProcessingLifetime";
import { checkpointCompletedTranscription } from "./recordingContentService";
import { recordSpeechSnippetOutcome } from "../metrics";
import { transcribeSnippet } from "./transcriptionService";
import { speechAdmissionMetadata } from "./transcriptionInputService";
import { maybeRespondLive } from "../liveVoice";

export type SnippetProcessingOptions = {
  forceTranscribe?: boolean;
  skipLiveVoice?: boolean;
};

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

type SnippetFinalization =
  | {
      kind: "reuse";
      transcript: TranscriptVariant;
      duration: number;
      mode: SpeechDetectionMode;
    }
  | { kind: "too_short"; duration: number }
  | { kind: "noise_gate"; fastFinalizationEnabled: boolean }
  | {
      kind: "transcribe";
      fastFinalizationEnabled: boolean;
      latestFastText?: string;
    };

function selectSnippetFinalization(
  meeting: MeetingData,
  snippet: AudioSnippet,
  audioFileData: AudioFileData,
  options: SnippetProcessingOptions,
): SnippetFinalization {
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
    return { kind: "reuse", transcript: latestFastTranscript, duration, mode };
  }
  if (hasAudio && (duration > minSnippetSeconds || options.forceTranscribe)) {
    if (
      options.forceTranscribe ||
      !shouldSkipByNoiseGate(meeting, snippet, "slow")
    ) {
      return { kind: "transcribe", fastFinalizationEnabled, latestFastText };
    }
    return { kind: "noise_gate", fastFinalizationEnabled };
  }
  return { kind: "too_short", duration };
}

/** Register the speaker write and all transcription work before the caller detaches this snippet. */
export function startSnippetFinalization(
  meeting: MeetingData,
  snippet: AudioSnippet,
  options: SnippetProcessingOptions,
  finalizationStartedAt: number,
) {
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

  const finalization = selectSnippetFinalization(
    meeting,
    snippet,
    audioFileData,
    options,
  );
  if (finalization.kind === "reuse") {
    const { duration, mode, transcript } = finalization;
    const speakerLabel = resolveSpeakerLabel(meeting, snippet.userId);
    console.log(
      `Fast transcript covers snippet, skipping slow transcription: guildId=${meeting.guildId} channelId=${meeting.channelId} meetingId=${meeting.meetingId} userId=${snippet.userId} speaker=${speakerLabel} duration=${duration.toFixed(2)}s bytes=${getAudioBytes(snippet)}`,
      speechAdmissionMetadata({
        kind: "reused",
        origin: snippet.lastFastSpeechAdmission,
      }),
    );
    audioFileData.transcriptionFailed = false;
    audioFileData.transcript = transcript.text;
    recordSpeechSnippetOutcome({
      mode,
      phase: "slow",
      outcome: "reused",
      audioSeconds: duration,
      durationMs: performance.now() - finalizationStartedAt,
    });
    audioFileData.transcriptCorrespondence = copyCorrespondence(
      transcript.correspondence,
    );
  } else if (finalization.kind === "transcribe") {
    const { fastFinalizationEnabled, latestFastText } = finalization;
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
          noiseGateEnabledOverride: options.forceTranscribe ? false : undefined,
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
  } else if (finalization.kind === "noise_gate") {
    recordSlowNoiseGateOmission(
      audioFileData,
      inputCorrespondence,
      finalization.fastFinalizationEnabled,
    );
  } else {
    audioFileData.terminalOmission = copyCorrespondence(inputCorrespondence);
    const speakerLabel = resolveSpeakerLabel(meeting, snippet.userId);
    const audioBytes = getAudioBytes(snippet);
    console.log(
      `Snippet less than minimum transcription length, not transcribing: guildId=${meeting.guildId} channelId=${meeting.channelId} meetingId=${meeting.meetingId} userId=${snippet.userId} speaker=${speakerLabel} duration=${finalization.duration.toFixed(2)}s bytes=${audioBytes} timestamp=${snippet.timestamp}`,
    );
  }

  audioFileData.processingPromise = runMeetingProcessingEffect(meeting, () =>
    Promise.all(promises).then(() => {
      audioFileData.processing = false;
      if (!getMeetingProcessingSignal(meeting).aborted)
        checkpointCompletedTranscription(meeting, undefined, [audioFileData]);
    }),
  );
}
