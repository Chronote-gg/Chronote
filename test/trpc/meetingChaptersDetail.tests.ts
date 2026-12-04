import { expect, jest, test } from "@jest/globals";
import { getMeetingHistoryService } from "../../src/services/meetingHistoryService";
import { resolveMeetingArtifactAccess } from "../../src/services/meetingArtifactAccessService";
import { getSignedObjectUrl } from "../../src/services/storageService";
import { buildCaller } from "../utils/trpcCaller";

export function registerMeetingChaptersDetailTests() {
  const mockedGetMeetingHistory = jest.mocked(getMeetingHistoryService);
  const mockedResolveMeetingArtifactAccess = jest.mocked(
    resolveMeetingArtifactAccess,
  );
  const mockedGetSignedObjectUrl = jest.mocked(getSignedObjectUrl);
  test.each([
    {
      transcriptAccess: true,
      audioAccess: true,
      expected: [{ title: "Opening", seconds: 1.25 }],
    },
    { transcriptAccess: true, audioAccess: false, expected: [] },
    { transcriptAccess: false, audioAccess: true, expected: [] },
    { transcriptAccess: true, audioAccess: true, pending: true, expected: [] },
  ])(
    "projects chapters and pending audio with access and render state $transcriptAccess/$audioAccess/$pending",
    async ({ transcriptAccess, audioAccess, pending, expected }) => {
      const meetingId = "channel-1#2025-01-01T00:00:00.000Z";
      mockedGetMeetingHistory.mockResolvedValue({
        guildId: "guild-1",
        channelId_timestamp: meetingId,
        meetingId: "meeting-1",
        channelId: "channel-1",
        timestamp: "2025-01-01T00:00:00.000Z",
        participants: [],
        duration: 60,
        transcribeMeeting: true,
        generateNotes: true,
        transcriptS3Key: "transcript.json",
        audioS3Key: pending ? undefined : "audio.mp3",
        recordingJob: {
          id: "job-1",
          state: pending ? "pending" : "done",
          omittedAudio: [],
        },
        chapters: {
          audioKey: "audio.mp3",
          transcriptKey: "transcript.json",
          entries: [{ title: "Opening", seconds: 1.25 }],
        },
      });
      mockedResolveMeetingArtifactAccess.mockResolvedValue({
        transcriptAccessEnabled: transcriptAccess,
        audioAccessEnabled: audioAccess,
      });
      mockedGetSignedObjectUrl.mockResolvedValue(
        "https://example.test/audio.mp3",
      );

      const result = await buildCaller().meetings.detail({
        serverId: "guild-1",
        meetingId,
      });
      expect(result.meeting).toMatchObject({
        chapters: expected,
        chaptersPendingAudio: Boolean(pending),
      });
    },
  );
}
