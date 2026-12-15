import type { MeetingChapter } from "../../types/meetingChapters";
import type { MeetingEvent } from "../../types/meetingTimeline";

const milliseconds = (seconds: number) => Math.round(seconds * 1_000);

type TimedEvent = Pick<MeetingEvent, "offsetSeconds" | "speechRanges"> & {
  type: string;
};

function speechAnchors<T extends TimedEvent>(
  events: T[],
  recordingStart: number,
) {
  const anchors = new Map<number, T>();
  for (const event of events) {
    if (event.type !== "voice" || !event.speechRanges?.length) continue;
    // Chapter generation anchors each segment at its first recorded speech.
    // A segment's own timestamp can include silence before that speech.
    const first = event.speechRanges.reduce(
      (earliest, { start }) =>
        start >= recordingStart ? Math.min(earliest, start) : earliest,
      Infinity,
    );
    const time = milliseconds(first);
    if (Number.isFinite(time) && !anchors.has(time)) anchors.set(time, event);
  }
  return anchors;
}

export function groupTranscriptChapters<T extends TimedEvent>(
  chapters: MeetingChapter[],
  visibleEvents: T[],
  recordingStart: number,
) {
  const groups = new Map<T | undefined, MeetingChapter[]>();
  if (!chapters.length) return groups;
  const anchors = speechAnchors(visibleEvents, recordingStart);
  for (const chapter of chapters) {
    const time = milliseconds(chapter.seconds + recordingStart);
    const row =
      anchors.get(time) ??
      visibleEvents.find(
        ({ offsetSeconds = -Infinity }) => milliseconds(offsetSeconds) >= time,
      );
    const group = groups.get(row);
    if (group) group.push(chapter);
    else groups.set(row, [chapter]);
  }
  return groups;
}
