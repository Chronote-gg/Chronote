import { GUIDED_DEMO_CONTEXT } from "../services/chronoteDemo";
import type { MeetingHistory } from "../types/db";
import { MEETING_START_REASONS } from "../types/meetingLifecycle";

const PREFIX = "autorecord_setup:";
export type AutoRecordSetupAction = "open" | "enable" | "cancel";

export function autoRecordSetupId(
  action: AutoRecordSetupAction,
  historyKey: string,
  textChannelId: string,
) {
  return `${PREFIX}${action}:${textChannelId}:${historyKey}`;
}

export function parseAutoRecordSetupId(customId: string) {
  const match =
    /^autorecord_setup:(open|enable|cancel):(\d{17,20}):(\d{17,20}#.+)$/.exec(
      customId,
    );
  if (!match) return;
  const [, action, textChannelId, historyKey] = match;
  return { action: action as AutoRecordSetupAction, textChannelId, historyKey };
}

export function isAutoRecordSetupMeeting(history: MeetingHistory) {
  return (
    history.ownershipScope !== "personal" &&
    history.startReason === MEETING_START_REASONS.MANUAL_COMMAND &&
    !history.isAutoRecording &&
    !history.guidedDemo &&
    history.context !== GUIDED_DEMO_CONTEXT &&
    !history.archivedAt &&
    history.generateNotes &&
    Boolean(history.notes?.trim()) &&
    (!history.processing?.notes || history.processing.notes === "generated")
  );
}
