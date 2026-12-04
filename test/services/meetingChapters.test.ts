import {
  chapterCandidates,
  resolveChapterAnchors,
  verifiedMeetingChapters,
} from "../../src/services/meetingChapters";
import type { MeetingHistory } from "../../src/types/db";
import type { TranscriptSegment } from "../../src/types/transcript";

const captureStart = "2026-12-01T00:00:10.000Z";
const origin = Date.parse(captureStart);
const segment = (
  overrides: Partial<TranscriptSegment> = {},
): TranscriptSegment => ({
  userId: "speaker",
  source: "voice",
  startedAt: "2026-12-01T00:00:28.000Z",
  text: "New topic",
  ...overrides,
});

it("uses verified speech ranges in recording time rather than transcript timestamps", () => {
  const candidates = chapterCandidates(
    [
      segment(),
      segment({
        source: "chat_tts",
        speechRangesMs: [{ start: origin, end: origin + 500 }],
      }),
      segment({
        speechRangesMs: [
          { start: origin + 3000, end: origin + 3100 },
          { start: origin - 100, end: origin + 100 },
          { start: origin + 1250, end: origin + 1550 },
        ],
      }),
      segment({ speechRangesMs: [{ start: origin, end: origin + 400 }] }),
    ],
    captureStart,
  );
  expect(
    resolveChapterAnchors(
      [
        { title: " Second ", anchorId: "s3" },
        { title: "Missing", anchorId: "s1" },
        { title: "Invented", anchorId: "s7" },
        { title: "First", anchorId: "s4" },
        { title: "Duplicate", anchorId: "s4" },
      ],
      candidates,
    ),
  ).toEqual([
    { title: "First", seconds: 0 },
    { title: "Second", seconds: 1.25 },
  ]);
});

it("serves chapters only after the bound audio is published alongside the same transcript", () => {
  const entries = [{ title: "Opening", seconds: 0 }];
  const history = {
    chapters: {
      audioKey: "mixed.mp3",
      transcriptKey: "transcript.json",
      entries,
    },
    audioS3Key: "mixed.mp3",
    transcriptS3Key: "transcript.json",
    recordingJob: { state: "done" },
  } as MeetingHistory;
  expect(verifiedMeetingChapters(history)).toEqual(entries);
  expect(
    verifiedMeetingChapters({ ...history, audioS3Key: "replacement.mp3" }),
  ).toEqual([]);
  expect(
    verifiedMeetingChapters({
      ...history,
      transcriptS3Key: "replacement.json",
    }),
  ).toEqual([]);
  expect(
    verifiedMeetingChapters({ ...history, recordingJob: undefined }),
  ).toEqual([]);
});
