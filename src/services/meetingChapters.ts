import type { MeetingHistory } from "../types/db";
import type { MeetingChapter } from "../types/meetingChapters";
import type { TranscriptSegment } from "../types/transcript";

export function sampleChapterTimeline<T>(entries: T[], limit: number): T[] {
  if (entries.length <= limit) return entries;
  const intervals = Math.max(1, limit - 1);
  return Array.from(
    { length: limit },
    (_, index) =>
      entries[Math.floor((index * (entries.length - 1)) / intervals)],
  );
}

export function chapterCandidates(
  segments: TranscriptSegment[],
  captureStartedAt?: string | null,
) {
  const origin = Date.parse(captureStartedAt ?? "");
  if (!Number.isFinite(origin)) return [];
  return segments.flatMap((segment, index) => {
    const text = segment.text?.trim();
    if (segment.source !== "voice" || !text) return [];
    if (!Array.isArray(segment.speechRangesMs)) return [];
    const start = segment.speechRangesMs
      .filter(
        (range) =>
          Number.isFinite(range.start) &&
          Number.isFinite(range.end) &&
          range.start >= origin &&
          range.end > range.start,
      )
      .reduce((first, range) => Math.min(first, range.start), Infinity);
    if (!Number.isFinite(start)) return [];
    return [{ id: `s${index + 1}`, text, seconds: (start - origin) / 1_000 }];
  });
}

export function resolveChapterAnchors(
  anchors: { title: string; anchorId: string }[],
  candidates: ReturnType<typeof chapterCandidates>,
): MeetingChapter[] {
  const offsets = new Map(candidates.map(({ id, seconds }) => [id, seconds]));
  const byTime = new Map<number, MeetingChapter>();
  for (const { title, anchorId } of anchors) {
    const seconds = offsets.get(anchorId);
    const label = title
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 100)
      .replace(/<@[!&]?\d*$/, "")
      .trimEnd();
    if (seconds !== undefined && label && !byTime.has(seconds))
      byTime.set(seconds, { title: label, seconds });
  }
  return sampleChapterTimeline(
    [...byTime.values()].sort((a, b) => a.seconds - b.seconds),
    30,
  );
}

export function verifiedMeetingChapters(history: MeetingHistory) {
  const chapters = history.chapters;
  if (
    chapters &&
    history.recordingJob?.state === "done" &&
    chapters.audioKey === history.audioS3Key &&
    chapters.transcriptKey === history.transcriptS3Key
  )
    return chapters.entries;
  return [];
}
