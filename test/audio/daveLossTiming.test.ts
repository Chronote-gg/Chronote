import {
  DaveLossTiming,
  type DaveLossTimingSummary,
  type VoicePacketTiming,
} from "../../src/utils/daveLossTiming";

function packet(
  sequence: number,
  timestamp: number,
  overrides: Partial<VoicePacketTiming> = {},
) {
  return {
    sequence,
    timestamp,
    ssrc: 7,
    marker: false,
    receivedAtMs: 100,
    ...overrides,
  };
}

function collector() {
  const summary: DaveLossTimingSummary = {
    adjacentDecodedPacketDurationCounts: {},
    rtpEstimateMs: 0,
    rtpEstimatedPackets: 0,
  };
  return { summary, timing: new DaveLossTiming(summary) };
}

test("observes decoded cadence and estimates a mixed-duration burst across RTP wraparound", () => {
  const { timing, summary } = collector();
  timing.decoded(packet(65534, 0xffff_ff00), 480);
  timing.drop(packet(65535, 224));
  timing.drop(packet(0, 704));
  timing.decoded(packet(1, 1664), 960);
  expect(summary.rtpEstimatedPackets).toBe(0);
  timing.decoded(packet(2, 2624), 960);
  expect(summary).toEqual({
    adjacentDecodedPacketDurationCounts: { 10: 1, 20: 1 },
    rtpEstimateMs: 30,
    rtpEstimatedPackets: 2,
  });
});

test.each([
  ["an absent RTP sequence", packet(3, 1920)],
  ["an implausible silence interval", packet(2, 4800)],
  ["a talkspurt marker", packet(2, 1920, { marker: true })],
  ["a different SSRC", packet(2, 1920, { ssrc: 8 })],
  [
    "an arrival outside the neighborhood",
    packet(2, 1920, { receivedAtMs: 2000 }),
  ],
  ["a repeated timestamp", packet(2, 960)],
  ["metadata absent", undefined],
])("does not assign DAVE duration with %s", (_reason, following) => {
  const { timing, summary } = collector();
  timing.decoded(packet(0, 0), 960);
  timing.drop(packet(1, 960));
  timing.decoded(following, 960);
  timing.decoded(packet(3, 2880), 960);
  expect(summary.rtpEstimatedPackets).toBe(0);
  expect(summary.rtpEstimateMs).toBe(0);
});

test("leaves startup, trailing, duplicate, and immediately recovered drops unknown", () => {
  const { timing, summary } = collector();
  timing.drop(packet(0, 0));
  timing.decoded(packet(1, 960), 960);
  timing.drop(packet(2, 1920));
  timing.drop(packet(2, 1920));
  timing.decoded(packet(3, 2880), 960);
  timing.drop(packet(4, 3840));
  timing.decoded(packet(5, 4800), 960);
  timing.decoded(packet(4, 3840), 960);
  timing.drop(packet(6, 5760));
  expect(summary.rtpEstimatedPackets).toBe(0);
});
