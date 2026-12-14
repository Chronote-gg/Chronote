/** @jest-environment node */
jest.mock("dotenv", () => ({ config: () => ({ parsed: {} }) }));
jest.mock("../../src/services/recordingContentService");

import { createRecordingCheckpointCapture } from "../../src/services/recordingCheckpointCapture";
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
  expect(streams[0].listenerCount("rtpNonMedia")).toBe(0);
  expect(streams[0].listenerCount("rtpShortDatagram")).toBe(0);
  expect(streams[0].listenerCount("rtpInvalidLength")).toBe(0);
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
        rtpNonMediaPackets: 0,
        rtpShortDatagrams: 0,
        rtpInvalidLengthPackets: 0,
        pendingPackets: 4,
        decryptFailedPackets: 1,
        audioUpperBoundMs: 600,
        adjacentDecodedPacketDurationCounts: {},
        rtpEstimateMs: 0,
        rtpEstimatedPackets: 0,
        rtpUnknownPackets: 5,
        rtpUnestimatedPacketCounts: { missingRtp: 5 },
        decryptFailureCounts: { other: 1 },
        receiverRecovery: {
          decryptDropsByPhase: { ready: 0, resuming: 0, other: 1 },
          decryptTriggeredResets: 0,
          pendingAfterDecryptReset: 0,
          authenticatedReadyStreakBreaks: 0,
        },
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

test("no-drop coverage separates empty packets, invalid lengths and short datagrams", async () => {
  const streams: PassThrough[] = [];
  const { meeting } = createMeeting(streams);
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await subscribeToUserVoice(meeting, "user-1");
    for (let i = 0; i < 52; i++) streams[0].emit("rtpNonMedia");
    for (let i = 0; i < 19; i++) streams[0].emit("rtpShortDatagram");
    streams[0].emit("rtpInvalidLength");
    expect(meeting.audioData.captureIncomplete).toBeUndefined();
    stopRecordingCapture(meeting);
    stopRecordingCapture(meeting);
    expect(warn).toHaveBeenCalledTimes(1);
    const prefix = "DAVE receive loss summary ";
    expect(warn.mock.calls[0][0]).toContain(prefix);
    expect(
      JSON.parse(String(warn.mock.calls[0][0]).slice(prefix.length)),
    ).toMatchObject({
      rtpNonMediaPackets: 52,
      rtpShortDatagrams: 19,
      rtpInvalidLengthPackets: 1,
      decryptFailedPackets: 0,
      pendingPackets: 0,
      audioUpperBoundMs: 0,
      rtpEstimatedPackets: 0,
      rtpUnknownPackets: 0,
      rtpUnestimatedPacketCounts: {},
      receiverRecovery: {
        decryptDropsByPhase: { ready: 0, resuming: 0, other: 0 },
        decryptTriggeredResets: 0,
        pendingAfterDecryptReset: 0,
        authenticatedReadyStreakBreaks: 0,
      },
      captureWallMs: expect.any(Number),
    });
  } finally {
    stopRecordingCapture(meeting);
    warn.mockRestore();
  }
});

test.each([
  ["rtpNonMedia", "info"],
  ["rtpShortDatagram", "warn"],
  ["rtpInvalidLength", "warn"],
])("logs %s at the appropriate level once at stop", async (event, level) => {
  const streams: PassThrough[] = [];
  const { meeting } = createMeeting(streams);
  const info = jest.spyOn(console, "info").mockImplementation(() => undefined);
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await subscribeToUserVoice(meeting, "user-1");
    for (let n = 0; n < 60; n++) streams[0].emit(event);
    expect(info).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    stopRecordingCapture(meeting);
    stopRecordingCapture(meeting);
    expect(info).toHaveBeenCalledTimes(level === "info" ? 1 : 0);
    expect(warn).toHaveBeenCalledTimes(level === "warn" ? 1 : 0);
    expect(meeting.audioData.captureIncomplete).toBeUndefined();
    expect(meeting.audioData.daveLossUpperBoundMs).toBeUndefined();
  } finally {
    stopRecordingCapture(meeting);
    info.mockRestore();
    warn.mockRestore();
  }
});

test("receiver stop reports RTP estimates and counts drops left by replacement and stop", async () => {
  const streams: PassThrough[] = [];
  const { meeting, receiver } = createMeeting(streams);
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  const rtp = (sequence: number) => ({
    sequence,
    timestamp: 960 * sequence,
    ssrc: 42,
    marker: false,
    receivedAtMs: 100,
  });
  function decode(sequence: number, stream = streams[0]) {
    const packet = Buffer.from([0xf8, 0xff, 0xfe]);
    receiver.packetDiagnostics.set(packet, { rtp: rtp(sequence) });
    stream.write(packet);
  }
  try {
    await subscribeToUserVoice(meeting, "user-1");
    decode(1);
    streams[0].emit("davePendingInput", {}, {}, rtp(2));
    decode(3);
    decode(4);
    streams[0].emit("daveDecryptDrop", rtp(5), "cryptorRejected");
    await subscribeToUserVoice(meeting, "user-1");
    expect(streams).toHaveLength(2);
    decode(10, streams[1]);
    streams[1].emit(
      "daveDecryptDrop",
      rtp(11),
      "synthetic unrecognized failure",
    );
    stopRecordingCapture(meeting);
    const prefix = "DAVE receive loss summary ";
    const summary = warn.mock.calls
      .map(([line]) => String(line))
      .find((line) => line.startsWith(prefix));
    expect(summary).toBeDefined();
    expect(JSON.parse(summary!.slice(prefix.length))).toMatchObject({
      pendingPackets: 1,
      decryptFailedPackets: 2,
      audioUpperBoundMs: 360,
      adjacentDecodedPacketDurationCounts: { 20: 4 },
      rtpEstimateMs: 20,
      rtpEstimatedPackets: 1,
      rtpUnknownPackets: 2,
      rtpUnestimatedPacketCounts: { missingTrailingDecode: 2 },
      decryptFailureCounts: { cryptorRejected: 1, other: 1 },
    });
  } finally {
    stopRecordingCapture(meeting);
    warn.mockRestore();
  }
});

test("stop separates decrypt resets, resume drops, and authenticated Ready streak breaks", async () => {
  const streams: PassThrough[] = [];
  const { meeting, receiver } = createMeeting(streams);
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await subscribeToUserVoice(meeting, "user-1");
    const [stream] = streams;
    stream.emit("daveDecryptDrop", undefined, "passthroughDisabled", {
      networkingCode: 4,
      daveDecryptReset: true,
    });
    const reset = {};
    const pending = { daveResetReason: "decrypt-failures" };
    stream.emit("davePendingInput", pending, reset);
    stream.emit("davePendingInput", pending, reset);
    stream.emit("daveDecryptDrop", undefined, "passthroughDisabled", {
      networkingCode: 5,
    });
    stream.emit("daveDecryptDrop", undefined, "cryptorRejected", {
      networkingCode: 4,
    });
    const packet = Buffer.from([0xf8, 0xff, 0xfe]);
    receiver.packetDiagnostics.set(packet, {
      daveAuthenticatedReadyStreakBreak: true,
    });
    stream.write(packet);

    stopRecordingCapture(meeting);
    const prefix = "DAVE receive loss summary ";
    const line = warn.mock.calls
      .map(([message]) => String(message))
      .find((message) => message.startsWith(prefix));
    expect(JSON.parse(line!.slice(prefix.length))).toMatchObject({
      pendingPackets: 2,
      decryptFailedPackets: 3,
      rtpUnknownPackets: 5,
      receiverRecovery: {
        decryptDropsByPhase: { ready: 2, resuming: 1, other: 0 },
        decryptTriggeredResets: 1,
        pendingAfterDecryptReset: 2,
        authenticatedReadyStreakBreaks: 1,
      },
    });
  } finally {
    stopRecordingCapture(meeting);
    warn.mockRestore();
  }
});

test("capture stop reports only aggregate checkpoint corrections from decoded RTP", async () => {
  jest.useFakeTimers({ now: 1000 });
  const streams: PassThrough[] = [];
  const { meeting, receiver } = createMeeting(streams);
  const capture = createRecordingCheckpointCapture({
    directory: "unused",
    remoteOnly: true,
    startedAt: Date.now(),
    signal: new AbortController().signal,
    stopCapture: (reason) => {
      throw new Error(reason);
    },
    commit: async () => true,
  });
  meeting.recordingCapture = capture;
  const info = jest.spyOn(console, "info").mockImplementation(() => undefined);
  try {
    await subscribeToUserVoice(meeting, "user-1");
    for (let i = 0; i < 14; i++) {
      const packet = Buffer.from([0xf8, 0xff, 0xfe]);
      const receivedAtMs = i === 0 ? 1000 : 1220;
      jest.setSystemTime(receivedAtMs);
      receiver.packetDiagnostics.set(packet, {
        rtp: {
          sequence: i,
          timestamp: i * 960,
          ssrc: 42,
          marker: false,
          receivedAtMs,
        },
      });
      streams[0].write(packet);
    }
    stopRecordingCapture(meeting);
    stopRecordingCapture(meeting);
    const prefix = "DAVE receive loss summary ";
    const lines = info.mock.calls
      .map(([value]) => String(value))
      .filter((line) => line.startsWith(prefix));
    expect(lines).toHaveLength(1);
    const summary = JSON.parse(lines[0].slice(prefix.length));
    expect(summary.checkpointRtpTiming).toEqual({
      candidates: 1,
      correctedGaps: 1,
      correctedMs: 200,
    });
    expect(summary.audioUpperBoundMs).toBe(0);
  } finally {
    stopRecordingCapture(meeting);
    info.mockRestore();
    await capture.finish();
    capture.releaseSettledBuffers();
    jest.useRealTimers();
  }
});
