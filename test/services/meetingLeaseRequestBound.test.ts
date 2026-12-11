/** @jest-environment node */
import { setTimeout as sleep } from "node:timers/promises";
import { createMockMeetingLeaseRepository } from "../../src/repositories/meetingLeaseRepository";
import { LIFECYCLE } from "../../src/services/lifecycleTiming";
import { createMeetingLeaseService } from "../../src/services/meetingLease";
import type { SessionReservation } from "../../src/types/meetingHistoryTransition";

const SLOW_REQUEST_MS = 100;

/** A release that settles after `SLOW_REQUEST_MS`, under the default request bound. */
function releaseSlowly() {
  const repository = createMockMeetingLeaseRepository(
    new Map(),
    new Map(),
    new Map(),
  );
  const service = createMeetingLeaseService({
    repository: {
      ...repository,
      async release(ownership, signal) {
        await sleep(SLOW_REQUEST_MS);
        return repository.release(ownership, signal);
      },
    },
    instanceId: () => "synthetic-owner",
    nowMs: () => Date.now(),
    schedule: () => () => undefined,
  });
  const reservation: SessionReservation = {
    guildId: "synthetic-guild",
    meetingId: "synthetic-meeting",
    ownerInstanceId: "synthetic-owner",
    executionVersion: 1,
    voiceOperationAttemptId: "synthetic-attempt",
    reservedAt: Date.now(),
    sessionMode: "tts_only",
  };
  return service.releaseSessionLease(reservation);
}

test("a lease request is bounded by leaseRequestMs, not the heartbeat", async () => {
  jest.replaceProperty(LIFECYCLE, "leaseHeartbeatMs", SLOW_REQUEST_MS / 10);
  jest.replaceProperty(LIFECYCLE, "leaseRequestMs", SLOW_REQUEST_MS * 10);
  await expect(releaseSlowly()).resolves.toBeUndefined();
});

test("a lease request that outlasts leaseRequestMs is abandoned", async () => {
  jest.replaceProperty(LIFECYCLE, "leaseRequestMs", SLOW_REQUEST_MS / 10);
  await expect(releaseSlowly()).rejects.toThrow("aborted due to timeout");
});
