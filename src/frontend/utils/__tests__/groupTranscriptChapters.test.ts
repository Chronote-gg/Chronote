import type { MeetingEvent } from "../../../types/meetingTimeline";
import { groupTranscriptChapters } from "../groupTranscriptChapters";

const opening: MeetingEvent = {
  id: "opening",
  type: "voice",
  text: "Opening",
  time: "0:02",
  offsetSeconds: 2,
  speechRanges: [
    { start: 2.1, end: 2.5 },
    { start: 3.3, end: 4 },
  ],
};
const topic: MeetingEvent = {
  id: "topic",
  type: "voice",
  text: "Next topic",
  time: "0:03",
  offsetSeconds: 3.2,
  speechRanges: [{ start: 3.3, end: 4.1 }],
};
const chat: MeetingEvent = {
  id: "message",
  type: "chat",
  text: "Reply",
  time: "0:04",
  offsetSeconds: 4,
};
const chapter = { title: "Discussion", seconds: 1.2 };

it("uses the first recorded speech of the right row even when another speaker resumes at the same time", () => {
  const groups = groupTranscriptChapters(
    [chapter],
    [opening, topic, chat],
    2.1,
  );
  expect(groups.get(topic)).toEqual([chapter]);
  expect(groups.size).toBe(1);
});

it("skips speech before recording began and compares the two clocks to the millisecond", () => {
  const groups = groupTranscriptChapters(
    [{ ...chapter, seconds: 0.6 }],
    [opening, chat],
    2.7,
  );
  expect(groups.has(opening)).toBe(true);
});

it("keeps filtered chapter headings in order at the next visible event or the end", () => {
  const earlier = { title: "Agenda", seconds: 0 };
  const later = { title: "Wrap-up", seconds: 4 };
  const chapters = [earlier, chapter, later];
  const groups = groupTranscriptChapters(chapters, [chat], 2.1);
  expect(groups.get(chat)).toEqual([earlier, chapter]);
  expect(groups.get(undefined)).toEqual([later]);
  expect(groupTranscriptChapters(chapters, [], 2.1).get(undefined)).toEqual(
    chapters,
  );
  expect(groupTranscriptChapters([], [opening], 2.1).size).toBe(0);
});
