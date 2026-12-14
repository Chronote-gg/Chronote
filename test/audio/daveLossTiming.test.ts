import {
  DaveLossTiming,
  decodedRtpStep,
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

test.each([
  ["a timestamp jump", packet(2, 1920)],
  ["a missing sequence", packet(3, 960)],
  ["a reordered sequence", packet(0, 960)],
  ["a long wait", packet(2, 960, { receivedAtMs: 1200 })],
  ["a changed stream", packet(2, 960, { ssrc: 8 })],
])("does not close an apparent capture gap across %s", (_reason, next) => {
  expect(decodedRtpStep(packet(1, 0), 960, next)).toBe("unrelated");
});

test("stalls inside the loss-estimation window require further evidence", () => {
  const first = packet(1, 0);
  expect(
    decodedRtpStep(first, 960, packet(2, 960, { receivedAtMs: 180 })),
  ).toBe("adjacent");
  expect(
    decodedRtpStep(first, 960, packet(2, 960, { receivedAtMs: 181 })),
  ).toBe("delayed");
  expect(
    decodedRtpStep(
      first,
      960,
      packet(2, 960, { receivedAtMs: 181, marker: true }),
    ),
  ).toBe("unrelated");
});

function collector() {
  const summary: DaveLossTimingSummary = {
    adjacentDecodedPacketDurationCounts: {},
    rtpEstimateMs: 0,
    rtpEstimatedPackets: 0,
    rtpUnestimatedPacketCounts: {},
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
    rtpUnestimatedPacketCounts: {},
  });
});

test.each([
  ["sequenceDiscontinuity", packet(3, 1920)],
  ["timestampCadence", packet(2, 4800)],
  ["talkspurtMarker", packet(2, 1920, { marker: true })],
  ["streamChanged", packet(2, 1920, { ssrc: 8 })],
  ["arrivalDiscontinuity", packet(2, 1920, { receivedAtMs: 2000 })],
  ["timestampCadence", packet(2, 960)],
  ["missingRtp", undefined],
] as const)("counts a burst rejected for %s", (reason, following) => {
  const { timing, summary } = collector();
  timing.decoded(packet(0, 0), 960);
  timing.drop(packet(1, 960));
  timing.decoded(following, 960);
  timing.decoded(packet(3, 2880), 960);
  expect(summary.rtpEstimatedPackets).toBe(0);
  expect(summary.rtpEstimateMs).toBe(0);
  expect(summary.rtpUnestimatedPacketCounts).toEqual({ [reason]: 1 });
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
  timing.decoded(packet(5, 4800), 960);
  timing.drop(packet(6, 5760));
  timing.close();
  expect(summary.rtpEstimatedPackets).toBe(0);
  expect(summary.rtpUnestimatedPacketCounts).toEqual({
    missingLeadingDecode: 1,
    sequenceDiscontinuity: 3,
    missingTrailingDecode: 1,
  });
});

test("counts both packets when a burst ends before its estimate can be confirmed", () => {
  const { timing, summary } = collector();
  timing.decoded(packet(0, 0), 960);
  timing.drop(packet(1, 960));
  timing.drop(packet(2, 1920));
  timing.decoded(packet(3, 2880), 960);
  timing.close();
  timing.close();
  expect(summary.rtpEstimatedPackets).toBe(0);
  expect(summary.rtpUnestimatedPacketCounts).toEqual({
    missingConfirmation: 2,
  });
});
