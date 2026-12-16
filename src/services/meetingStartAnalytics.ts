import type { MeetingInitOptions } from "../meetings";
import { MEETING_START_REASONS } from "../types/meetingLifecycle";
import {
  RecordingStartStoppedError,
  RecordingVoiceNotReadyError,
} from "./voiceSession";
import { captureEvent } from "./analyticsService";

export type StartBlock =
  | "channel_unavailable"
  | "already_active"
  | "profile_unavailable"
  | "not_in_voice"
  | "target_not_in_voice"
  | "different_voice_channel"
  | "notes_destination"
  | "weekly_limit"
  | "bot_unavailable"
  | "bot_permissions";

type StartResult =
  | { outcome: "started"; reason: "initialized" }
  | { outcome: "blocked"; reason: StartBlock }
  | { outcome: "cancelled"; reason: "empty_channel" | "stopped" }
  | {
      outcome: "failed";
      reason: "voice_not_ready" | "interaction_failed" | "preparation_failed";
    }
  | { outcome: "unconfirmed"; reason: "start_error" };

export function rejectedStartResult(error: unknown): StartResult {
  if (error instanceof RecordingVoiceNotReadyError)
    return { outcome: "failed", reason: "voice_not_ready" };
  if (error instanceof RecordingStartStoppedError) {
    return {
      outcome: "cancelled",
      reason: error.channelEmpty ? "empty_channel" : "stopped",
    };
  }
  // An opaque initialization error can occur after meeting_started is emitted.
  return { outcome: "unconfirmed", reason: "start_error" };
}

/**
 * One result per claimed Discord command. A published controls message and
 * a private acknowledgement are separate from starting a recording.
 */
export function recordDiscordStartResult(
  interaction: { guildId: string | null; user: { id: string } },
  entry: "slash_command" | "context_menu",
  result: StartResult,
) {
  if (!interaction.guildId) return;
  captureEvent("meeting_start_result", {
    guildId: interaction.guildId,
    userId: interaction.user.id,
    properties: {
      surface: "discord",
      entry,
      outcome: result.outcome,
      reason: result.reason,
    },
  });
}

type FailedReservation = {
  error: unknown;
  receiving: boolean;
  captureStarted: boolean;
  stopped: boolean;
};

function reservationFailure(failure: FailedReservation): StartResult {
  // A late failure to promote the history row does not prove audio never started.
  if (failure.receiving || failure.captureStarted)
    return { outcome: "unconfirmed", reason: "start_error" };
  if (failure.stopped) return { outcome: "cancelled", reason: "stopped" };
  const result = rejectedStartResult(failure.error);
  return result.outcome === "unconfirmed"
    ? { outcome: "failed", reason: "preparation_failed" }
    : result;
}

/**
 * Discord records the whole command, including input checks. For auto and MCP
 * count only the worker that won the recording lease. Ignore voice-only sessions.
 */
export function recordReservedStartResult(
  options: MeetingInitOptions,
  failure?: FailedReservation,
) {
  if (options.sessionMode === "tts_only" || options.captureAudio === false)
    return;
  const remote = options.startReason === MEETING_START_REASONS.MCP;
  if (!remote && !options.isAutoRecording) return;
  const result = failure
    ? reservationFailure(failure)
    : { outcome: "started", reason: "initialized" };
  captureEvent("meeting_start_result", {
    guildId: options.guild.id,
    properties: {
      surface: remote ? "mcp" : "discord",
      entry: remote ? "mcp" : "auto_record",
      outcome: result.outcome,
      reason: result.reason,
    },
  });
}
