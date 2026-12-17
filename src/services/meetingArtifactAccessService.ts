import { CONFIG_KEYS } from "../config/keys";
import type { MeetingHistory } from "../types/db";
import { isPersonalMeeting } from "../utils/meetingOwnership";
import { readAttendeeAccessSetting } from "./attendeeAccessSetting";
import {
  getSnapshotBoolean,
  resolveConfigSnapshot,
} from "./unifiedConfigService";

export type MeetingArtifactAccess = {
  transcriptAccessEnabled: boolean;
  audioAccessEnabled: boolean;
};

const PERSONAL_MEETING_ARTIFACT_ACCESS: MeetingArtifactAccess = {
  transcriptAccessEnabled: true,
  audioAccessEnabled: true,
};

const UNAVAILABLE_MEETING_ARTIFACT_ACCESS: MeetingArtifactAccess = {
  transcriptAccessEnabled: false,
  audioAccessEnabled: false,
};

export async function resolveServerMeetingArtifactAccess(
  guildId: string,
): Promise<MeetingArtifactAccess> {
  try {
    const snapshot = await resolveConfigSnapshot({ guildId }, { strict: true });
    return {
      transcriptAccessEnabled: getSnapshotBoolean(
        snapshot,
        CONFIG_KEYS.meetings.transcriptAccessEnabled,
      ),
      audioAccessEnabled: getSnapshotBoolean(
        snapshot,
        CONFIG_KEYS.meetings.audioAccessEnabled,
      ),
    };
  } catch (error) {
    console.error("Failed to resolve meeting artifact access", {
      guildId,
      error,
    });
    return UNAVAILABLE_MEETING_ARTIFACT_ACCESS;
  }
}

export const resolveServerAttendeeAccessEnabled = (
  guildId: string,
): Promise<boolean> => readAttendeeAccessSetting(guildId, false);

export async function resolveMeetingArtifactAccess(
  meeting: Pick<
    MeetingHistory,
    "accessGrants" | "guildId" | "ownerUserId" | "ownershipScope"
  >,
): Promise<MeetingArtifactAccess> {
  if (isPersonalMeeting(meeting)) {
    return PERSONAL_MEETING_ARTIFACT_ACCESS;
  }
  return resolveServerMeetingArtifactAccess(meeting.guildId);
}
