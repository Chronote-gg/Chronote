import type { MeetingData } from "../types/meeting-data";
import { MEETING_END_REASONS } from "../types/meetingLifecycle";
import { autoRecordJoinSuppressionService } from "./autoRecordJoinSuppressionService";

const EXPLICIT_STOP_REASONS: ReadonlyArray<MeetingData["endReason"]> = [
  MEETING_END_REASONS.BUTTON,
  MEETING_END_REASONS.WEB_UI,
  MEETING_END_REASONS.MCP,
  MEETING_END_REASONS.LIVE_VOICE,
  MEETING_END_REASONS.LEAVE_COMMAND,
  MEETING_END_REASONS.DISMISSED,
];

type AutoRecordStop = Pick<
  MeetingData,
  "guildId" | "voiceChannel" | "meetingId"
> & { isAutoRecording?: boolean };

export function isExplicitAutoRecordStop(
  meeting: AutoRecordStop,
  endReason: MeetingData["endReason"],
): boolean {
  return Boolean(
    meeting.isAutoRecording && EXPLICIT_STOP_REASONS.includes(endReason),
  );
}

/** An explicit stop of an auto-recording keeps the bot out of the channel until it empties. */
export async function persistExplicitMeetingStop(
  meeting: AutoRecordStop,
  endReason: MeetingData["endReason"],
  signal?: AbortSignal,
) {
  if (!isExplicitAutoRecordStop(meeting, endReason)) return;
  await persistAutoRecordSuppression(meeting, "explicit_end", signal);
}

export async function persistAutoRecordSuppression(
  meeting: AutoRecordStop,
  reason: "explicit_end" | "forced_disconnect",
  signal?: AbortSignal,
): Promise<boolean> {
  if (!meeting.isAutoRecording) return false;
  const members = meeting.voiceChannel?.members;
  if (!members) return false;
  const nonBotMemberIds = members
    .filter((member) => !member.user.bot)
    .map((member) => member.id);
  return autoRecordJoinSuppressionService.suppressUntilEmpty({
    guildId: meeting.guildId,
    channelId: meeting.voiceChannel.id,
    nonBotMemberIds,
    reason,
    meetingId: meeting.meetingId,
    signal,
  });
}
