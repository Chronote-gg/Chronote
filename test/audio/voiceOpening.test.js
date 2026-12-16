/** @jest-environment node */

import { Buffer } from "node:buffer";
import { EventEmitter } from "node:events";
import { expect, jest, test, beforeEach, afterEach } from "@jest/globals";
import { VoiceReceiver, NetworkingStatusCode } from "@discordjs/voice";
import {
  watchVoiceOpening,
  recordOpeningDecode,
  finishVoiceOpening,
} from "../../src/utils/voiceOpening";
import {
  logDaveReceiveSummary,
  startDaveReceiveTiming,
} from "../../src/utils/daveLossTiming";

const sender = "generated";
const bot = "recorder";
const environment = {
  frontend: { siteUrl: "https://sandbox.chronote.gg" },
  langfuse: { tracingEnvironment: "sandbox" },
  discord: { clientId: bot },
};
function fixture() {
  const udp = new EventEmitter();
  const networking = new EventEmitter();
  networking.state = { code: NetworkingStatusCode.Ready, udp };
  const connection = new EventEmitter();
  connection.state = { status: "ready", networking };
  const receiver = new VoiceReceiver(connection);
  connection.receiver = receiver;
  const input = receiver.subscribe(sender);
  receiver.subscribe(bot);
  const controller = new AbortController();
  const meeting = {
    captureAudio: true,
    sessionMode: "meeting",
    creator: { id: sender, bot: false },
    ownershipSignal: controller.signal,
    startTriggeredByUserId: sender,
    startReason: "manual_command",
    isAutoRecording: false,
    meetingContext: "Generated speech calibration",
    guild: { client: { user: { id: bot } } },
    voiceChannel: {
      members: new Map([
        [sender, {}],
        [bot, {}],
      ]),
    },
    connection,
    audioData: {},
    captureStartedAt: new Date(),
    recordingCapture: {},
  };
  function packet(i, options = {}) {
    const b = Buffer.alloc(32);
    b[0] = 0x80;
    b[1] = 120;
    b.writeUInt16BE((65535 + i) & 65535, 2);
    b.writeUInt32BE((0xfffffc40 + 960 * i) >>> 0, 4);
    b.writeUInt32BE(445, 8);
    Object.assign(b, options);
    udp.emit("message", b);
  }
  function mapped(ssrc = 445, userId = sender) {
    receiver.ssrcMap.update({ userId, audioSSRC: ssrc });
  }
  function decode(i, extra = {}) {
    recordOpeningDecode(meeting, sender, {
      ssrc: 445,
      sequence: (65535 + i) & 65535,
      timestamp: (0xfffffc40 + 960 * i) >>> 0,
      marker: false,
      ...extra,
    });
  }
  const begin = (env = environment, registered = true) =>
    watchVoiceOpening(meeting, registered, env);
  const stop = () => finishVoiceOpening(meeting);
  function clean() {
    for (const [e, events] of [
      [udp, ["message", "close"]],
      [receiver.ssrcMap, ["update", "delete"]],
      [connection, ["stateChange"]],
      [networking, ["stateChange"]],
    ]) {
      for (const event of events) expect(e.listenerCount(event)).toBe(0);
    }
    expect(jest.getTimerCount()).toBe(0);
  }
  return {
    udp,
    networking,
    connection,
    receiver,
    controller,
    meeting,
    input,
    packet,
    mapped,
    decode,
    begin,
    stop,
    clean,
  };
}
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test("an observed zero requires the mapping, an unchanged subscription and a first decode", () => {
  const f = fixture();
  f.begin();
  jest.advanceTimersByTime(23000);
  f.mapped();
  f.packet(1);
  f.decode(1);
  expect(f.stop()).toMatchObject({
    status: "observed",
    priorHeaders: 0,
    contiguous20: 0,
    mappedMs: 23000,
    firstDecodeMs: 23000,
  });
  expect(f.stop()).toBeUndefined();
  f.clean();
});

test("only recent header shapes appear on the existing stop summary, never as lost media", () => {
  const f = fixture();
  const info = jest.spyOn(console, "info").mockImplementation(() => {});
  try {
    startDaveReceiveTiming(f.meeting);
    f.begin();
    f.packet(0, { 0: 0xa0, 1: 248 });
    f.packet(1);
    jest.advanceTimersByTime(25);
    f.mapped();
    f.mapped();
    f.packet(2);
    f.decode(2);
    logDaveReceiveSummary(f.meeting);
    expect(info).toHaveBeenCalledTimes(1);
    const summary = JSON.parse(
      info.mock.calls[0][0].replace("DAVE receive loss summary ", ""),
    );
    expect(summary).toMatchObject({
      voiceOpening: {
        status: "observed",
        priorHeaders: 2,
        contiguous20: 2,
        paddingFlags: 1,
        markers: 1,
      },
      pendingPackets: 0,
      decryptFailedPackets: 0,
      rtpUnknownPackets: 0,
      audioUpperBoundMs: 0,
    });
    expect(JSON.stringify(summary.voiceOpening)).not.toMatch(
      /generated|recorder|445|ssrc|sequence|timestamp|context|payload|buffer/i,
    );
    f.clean();
  } finally {
    info.mockRestore();
  }
});

test.each([
  ["wrong server", (f) => f.begin(environment, false)],
  [
    "untagged",
    (f) => {
      f.meeting.meetingContext = "other";
      f.begin();
    },
  ],
  [
    "different site",
    (f) =>
      f.begin({
        ...environment,
        frontend: { siteUrl: "https://example.invalid" },
      }),
  ],
  [
    "different tracing",
    (f) =>
      f.begin({
        ...environment,
        langfuse: { tracingEnvironment: "production" },
      }),
  ],
  [
    "other bot",
    (f) => f.begin({ ...environment, discord: { clientId: "other" } }),
  ],
  [
    "auto",
    (f) => {
      f.meeting.isAutoRecording = true;
      f.begin();
    },
  ],
  [
    "other start mode",
    (f) => {
      f.meeting.startReason = "mcp";
      f.begin();
    },
  ],
  [
    "another user",
    (f) => {
      f.meeting.startTriggeredByUserId = "other";
      f.begin();
    },
  ],
  [
    "extra member",
    (f) => {
      f.meeting.voiceChannel.members.set("other", {});
      f.begin();
    },
  ],
  [
    "disabled",
    (f) => {
      f.meeting.captureAudio = false;
      f.begin();
    },
  ],
  [
    "finishing",
    (f) => {
      f.meeting.finishing = true;
      f.begin();
    },
  ],
  [
    "lease lost",
    (f) => {
      f.controller.abort();
      f.begin();
    },
  ],
  [
    "missing subscription",
    (f) => {
      f.receiver.subscriptions.delete(sender);
      f.begin();
    },
  ],
  [
    "transport unready",
    (f) => {
      f.networking.state.code = NetworkingStatusCode.Resuming;
      f.begin();
    },
  ],
  [
    "no capture",
    (f) => {
      delete f.meeting.recordingCapture;
      f.begin();
    },
  ],
  [
    "playback only",
    (f) => {
      f.meeting.sessionMode = "tts_only";
      f.begin();
    },
  ],
])("does not observe %s", (_name, setup) => {
  const f = fixture();
  setup(f);
  expect(f.stop()).toBeUndefined();
  f.clean();
});

test.each([
  ["no_decode", () => {}],
  ["changed", (f) => f.receiver.ssrcMap.delete(445)],
  ["changed", (f) => f.mapped(445, "different")],
  ["changed", (f) => f.mapped(448)],
  [
    "changed",
    (f) => {
      f.receiver.subscriptions.delete(sender);
      f.receiver.subscribe(sender);
      f.packet(1);
    },
  ],
  ["aborted", (f) => f.controller.abort()],
  [
    "aborted",
    (f) => {
      f.meeting.captureAudio = false;
      f.packet(1);
    },
  ],
  ["unrelated", (f) => f.packet(1, { 11: 111 })],
  ["transport", (f) => f.udp.emit("close")],
  [
    "transport",
    (f) => {
      f.networking.state.code = NetworkingStatusCode.Resuming;
      f.networking.emit("stateChange");
    },
  ],
  [
    "transport",
    (f) => {
      f.connection.state.status = "disconnected";
      f.connection.emit("stateChange");
    },
  ],
  [
    "expired",
    (f) => {
      jest.advanceTimersByTime(1000);
      f.packet(1);
      f.decode(1);
    },
  ],
  ["unavailable", (f) => f.decode(1)],
  [
    "unavailable",
    (f) => {
      f.packet(1);
      f.decode(2);
    },
  ],
])("an uncovered window is %s, never a measured zero", (status, action) => {
  const f = fixture();
  f.begin();
  f.mapped();
  action(f);
  const result = f.stop();
  expect(result.status).toBe(status);
  expect(result).not.toHaveProperty("priorHeaders");
  f.clean();
});

test("an existing map cannot describe any earlier arrivals", () => {
  const f = fixture();
  f.mapped();
  f.begin();
  f.packet(1);
  f.decode(1);
  const result = f.stop();
  expect(result.status).toBe("already_mapped");
  expect(result).not.toHaveProperty("priorHeaders");
  f.clean();
});

test.each([
  [
    "overflow",
    (f) => {
      for (let i = 0; i < 65; i++) f.packet(i);
    },
  ],
  [
    "expired",
    (f) => {
      f.packet(0);
      jest.advanceTimersByTime(1000);
    },
  ],
  [
    "unrelated",
    (f) => {
      f.packet(0);
      f.mapped(999);
    },
  ],
  [
    "unrelated",
    (f) => {
      f.packet(0);
      f.packet(1, { 11: 112 });
    },
  ],
])("a discarded opening is marked %s", (status, trigger) => {
  const f = fixture();
  f.begin();
  trigger(f);
  f.clean();
  expect(f.stop()).toEqual(expect.objectContaining({ status }));
});

test.each([
  ["marker", { marker: true }, [0, 1], 0],
  ["gap", {}, [0, 3], 1],
  ["reorder", {}, [2, 1], 1],
  ["timestamp", { timestamp: 42 }, [0, 1], 0],
])("the contiguous suffix stops at a %s", (_kind, extra, seq, count) => {
  const f = fixture();
  f.begin();
  for (const i of seq) f.packet(i);
  const end = seq.at(-1) + 1;
  const override = extra.marker
    ? { 1: 248 }
    : extra.timestamp
      ? { 4: 0, 5: 0, 6: 0, 7: 42 }
      : {};
  f.mapped();
  f.packet(end, override);
  f.decode(end, extra);
  expect(f.stop()).toMatchObject({
    status: "observed",
    priorHeaders: 2,
    contiguous20: count,
  });
  f.clean();
});

test("only Opus-shaped headers match and no tracking listener outlives the observation", () => {
  const f = fixture();
  f.begin();
  f.begin();
  f.udp.emit("message", Buffer.alloc(3));
  f.packet(0, { 0: 0x40 });
  f.packet(0, { 1: 98 });
  f.packet(0, { 0: 0x90 });
  f.packet(0, { 0: 0x81 });
  f.mapped(555, bot);
  f.mapped();
  f.packet(1);
  f.decode(1);
  jest.advanceTimersByTime(60000);
  f.clean();
  f.packet(2);
  f.decode(2);
  expect(f.stop()).toMatchObject({
    status: "observed",
    priorHeaders: 0,
    decoded: 1,
    observedMs: 60000,
  });
});

test("a remap after first decode invalidates the earlier counters", () => {
  const f = fixture();
  f.begin();
  f.packet(0);
  f.mapped();
  f.packet(1);
  f.decode(1);
  f.mapped(446);
  const result = f.stop();
  expect(result.status).toBe("changed");
  expect(result).not.toHaveProperty("contiguous20");
  f.clean();
});
