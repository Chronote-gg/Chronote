import { isPersonalMeeting } from "../utils/meetingOwnership";
import type { MeetingHistory } from "../types/db";
import { verifiedMeetingChapters } from "./meetingChapters";
import { checkpointRecordingStartOffset } from "./meetingTimelineService";
import { getSignedObjectUrl } from "./storageService";

export async function projectMeetingAudio(
  history: MeetingHistory,
  artifactAccess: {
    audioAccessEnabled: boolean;
    transcriptAccessEnabled: boolean;
  },
  resolveMentions: (text: string) => string,
) {
  const { audioAccessEnabled, transcriptAccessEnabled } = artifactAccess;
  const audioUrl =
    audioAccessEnabled && history.audioS3Key
      ? isPersonalMeeting(history)
        ? await getSignedObjectUrl(history.audioS3Key)
        : "/api/meetings/" +
          encodeURIComponent(history.guildId) +
          "/" +
          encodeURIComponent(history.channelId_timestamp) +
          "/audio"
      : undefined;
  const chapters =
    audioUrl && transcriptAccessEnabled ? verifiedMeetingChapters(history) : [];
  return {
    audioUrl,
    audioStartOffsetSeconds: audioUrl
      ? checkpointRecordingStartOffset(history)
      : 0,
    audioAccessEnabled,
    chaptersPendingAudio: Boolean(
      audioAccessEnabled &&
      transcriptAccessEnabled &&
      history.chapters &&
      history.recordingJob?.state === "pending",
    ),
    chapters: chapters.map((chapter) => ({
      ...chapter,
      title: resolveMentions(chapter.title),
    })),
  };
}
