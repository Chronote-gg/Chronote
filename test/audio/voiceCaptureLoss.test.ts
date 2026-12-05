/** @jest-environment node */
jest.mock("dotenv", () => ({ config: () => ({ parsed: {} }) }));
jest.mock("../../src/services/recordingContentService");

import { createMeeting } from "./fixtures/voiceSubscriptionMeeting";
import { subscribeToUserVoice, stopRecordingCapture } from "../../src/audio";
import { OpusDiagnosticDecoder } from "../../src/utils/opusDiagnosticDecoder";
import { PassThrough } from "node:stream";

test("a small DAVE drop leaves capture active and eligible to finish without a warning", async () => {
  jest.useFakeTimers();
  const streams: PassThrough[] = [];
  const { meeting } = createMeeting(streams);
  const destroy = jest.spyOn(OpusDiagnosticDecoder.prototype, "destroy");
  try {
    await subscribeToUserVoice(meeting, "user-1");
    streams[0].emit("davePendingInput");
    expect(meeting.audioData.captureIncomplete).toBeUndefined();
    expect(streams[0].destroyed).toBe(false);
    expect(destroy).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    stopRecordingCapture(meeting);
    destroy.mockRestore();
    jest.useRealTimers();
  }
  expect(streams[0].listenerCount("davePendingInput")).toBe(0);
  expect(streams[0].listenerCount("daveDecryptDrop")).toBe(0);
});

test("small losses across reset episodes are counted together and logged at stop", async () => {
  const streams: PassThrough[] = [];
  const { meeting } = createMeeting(streams);
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await subscribeToUserVoice(meeting, "user-1");
    await subscribeToUserVoice(meeting, "user-2");
    const initialReset = {};
    const nextReset = {};
    const startup = { daveResetReason: "initial", networkingCode: 4 };
    const midMeeting = { daveResetReason: "epoch-1", networkingCode: 5 };
    streams[0].emit("daveDecryptDrop");
    streams[0].emit("davePendingInput", startup, initialReset);
    streams[1].emit("davePendingInput", startup, initialReset);
    streams[0].emit("davePendingInput", midMeeting, nextReset);
    streams[1].emit("davePendingInput", midMeeting, nextReset);
    const logs = warn.mock.calls
      .map(([line]) => line as string)
      .filter((line) => line.startsWith("DAVE pending input "));
    expect(
      logs.map((line) => JSON.parse(line.slice("DAVE pending input ".length))),
    ).toEqual([
      {
        meetingId: meeting.meetingId,
        meetingAgeMs: expect.any(Number),
        ...startup,
      },
      {
        meetingId: meeting.meetingId,
        meetingAgeMs: expect.any(Number),
        ...midMeeting,
      },
    ]);
    const marks = warn.mock.calls.filter(
      ([line]) => line === "Meeting capture marked incomplete",
    );
    expect(marks).toEqual([]);
    stopRecordingCapture(meeting);
    stopRecordingCapture(meeting);
    const prefix = "DAVE receive loss summary ";
    const summaries = warn.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.startsWith(prefix))
      .map((line) => JSON.parse(line.slice(prefix.length)));
    expect(summaries).toEqual([
      {
        meetingId: meeting.meetingId,
        pendingPackets: 4,
        decryptFailedPackets: 1,
        audioUpperBoundMs: 600,
        adjacentDecodedPacketDurationCounts: {},
        rtpEstimateMs: 0,
        rtpEstimatedPackets: 0,
        rtpUnknownPackets: 5,
        captureWallMs: expect.any(Number),
        belowWarningThreshold: true,
        firstDropAgeMs: expect.any(Number),
        lastDropAgeMs: expect.any(Number),
      },
    ]);
  } finally {
    stopRecordingCapture(meeting);
    warn.mockRestore();
  }
});

test("no-drop coverage is emitted once for a captured meeting", async () => {
  const { meeting } = createMeeting([]);
  const info = jest.spyOn(console, "info").mockImplementation(() => undefined);
  try {
    await subscribeToUserVoice(meeting, "user-1");
    stopRecordingCapture(meeting);
    stopRecordingCapture(meeting);
    expect(info).toHaveBeenCalledTimes(1);
    const prefix = "DAVE receive loss summary ";
    expect(info.mock.calls[0][0]).toContain(prefix);
    expect(
      JSON.parse(String(info.mock.calls[0][0]).slice(prefix.length)),
    ).toMatchObject({
      audioUpperBoundMs: 0,
      rtpEstimatedPackets: 0,
      rtpUnknownPackets: 0,
      captureWallMs: expect.any(Number),
    });
  } finally {
    stopRecordingCapture(meeting);
    info.mockRestore();
  }
});
