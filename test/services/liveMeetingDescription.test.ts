/** @jest-environment node */
import { publishLiveMeetingDescription } from "../../src/services/liveMeetingDescriptionMessage";
import type { MeetingData } from "../../src/types/meeting-data";
import { generateOpenAIText } from "../../src/services/openaiTextService";
import {
  recordLiveDescriptionSpeech,
  stopLiveMeetingDescription,
} from "../../src/services/liveMeetingDescription";

jest.mock("../../src/services/liveMeetingDescriptionMessage", () => ({
  publishLiveMeetingDescription: jest.fn(),
}));
jest.mock("../../src/services/configService", () => ({
  config: { notes: { liveDescription: true }, mock: { enabled: false } },
}));
jest.mock("../../src/services/modelFactory", () => ({
  getModelChoice: () => ({ model: "test" }),
}));
jest.mock("../../src/services/meetingModelOverrides", () => ({
  getMeetingModelOverrides: () => undefined,
}));
jest.mock("../../src/services/openaiModelParams", () => ({
  resolveChatParamsForRole: () => ({}),
}));
jest.mock("../../src/services/openaiTextService", () => ({
  generateOpenAIText: jest.fn(),
}));

const halfHour = 30 * 60 * 1000;
const start = Date.parse("2026-12-08T12:00:00Z");
const generate = jest.mocked(generateOpenAIText);
const makeMeeting = () =>
  ({
    meetingId: "live-fixture",
    generateNotes: true,
    startTime: new Date(start),
  }) as MeetingData;
const voice = (text: string, timestamp: number) => ({
  revision: 0,
  userId: "speaker-1",
  sourceId: "user:speaker-1",
  source: "voice" as const,
  timestamp,
  text,
  speakerLabel: "Maya",
  completedAt: new Date(timestamp).toISOString(),
});
beforeEach(() => {
  jest.useFakeTimers({ now: start });
  generate.mockReset();
});
afterEach(() => jest.useRealTimers());

test("appends new records, skips silent windows, and carries prior IDs for late corrections", async () => {
  const meeting = makeMeeting();
  generate
    .mockResolvedValueOnce(
      JSON.stringify({
        description: "The first plan uses Cedar Ramp.",
        entries: ["Cedar Ramp is the proposed entrance."],
      }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({
        description:
          "Oak Lift is now the confirmed entrance. <@12345> <@&67890>",
        entries: ["Supersedes W1-1: Oak Lift is the confirmed entrance."],
      }),
    );
  recordLiveDescriptionSpeech(meeting, [
    voice("Start with Cedar Ramp.", start),
  ]);
  await jest.advanceTimersByTimeAsync(halfHour - 1);
  expect(generate).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(meeting.liveDescription?.sentence).toContain("Cedar Ramp");
  await jest.advanceTimersByTimeAsync(halfHour * 2);
  expect(generate).toHaveBeenCalledTimes(1);
  recordLiveDescriptionSpeech(meeting, [
    voice("Actually, use Oak Lift.", start + halfHour * 3),
  ]);
  await jest.advanceTimersByTimeAsync(halfHour - 1);
  expect(generate).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  const sent = generate.mock.calls[1][0].input[1];
  expect(sent).toEqual({
    role: "user",
    content: JSON.stringify({
      priorEntries: ["W1-1: Cedar Ramp is the proposed entrance."],
      settledSpeech: "[5400s] Maya: Actually, use Oak Lift.",
    }),
  });
  expect(meeting.liveDescription).toEqual({
    sentence: "Oak Lift is now the confirmed entrance.",
    throughSeconds: 5400,
  });
});

test("stop aborts an outstanding preview and ignores its late result", async () => {
  const meeting = makeMeeting();
  let complete!: (result: string) => void;
  generate.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  recordLiveDescriptionSpeech(meeting, [voice("Decide the entrance.", start)]);
  await jest.advanceTimersByTimeAsync(halfHour);
  const signal = generate.mock.calls[0][0].signal;
  stopLiveMeetingDescription(meeting);
  expect(signal?.aborted).toBe(true);
  complete(JSON.stringify({ description: "Stale preview.", entries: [] }));
  await jest.advanceTimersByTimeAsync(halfHour);
  expect(meeting.liveDescription).toBeUndefined();
});

test("an overflow removes the previous description on both surfaces", async () => {
  const meeting = makeMeeting();
  generate.mockResolvedValueOnce(
    JSON.stringify({ description: "Cedar Ramp is the plan." }),
  );
  recordLiveDescriptionSpeech(meeting, [voice("Cedar Ramp.", start)]);
  await jest.advanceTimersByTimeAsync(halfHour);
  expect(meeting.liveDescription?.sentence).toBe("Cedar Ramp is the plan.");
  recordLiveDescriptionSpeech(meeting, [
    voice("a".repeat(80_001), start + halfHour),
  ]);
  expect(meeting.liveDescription).toBeNull();
  expect(publishLiveMeetingDescription).toHaveBeenLastCalledWith(
    meeting,
    undefined,
  );
});
