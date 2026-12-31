import { createMockMeetingHistoryTransitionRepository } from "../../src/repositories/meetingHistoryTransitions";
import type { ActiveMeetingLease, MeetingHistory } from "../../src/types/db";

/** Reports a stored object's size, as a metadata request does. */
export function inspectStored(objects: Map<string, Buffer>) {
  return async (key: string) => {
    const stored = objects.get(key);
    return stored && { contentLength: stored.byteLength };
  };
}

/** The in-memory history rows, leases and checkpoint objects a recording checkpoint is written to. */
export function inMemoryCheckpointStore(
  histories: Map<string, MeetingHistory[]>,
  leases: Map<string, ActiveMeetingLease>,
) {
  return {
    repository: createMockMeetingHistoryTransitionRepository(histories, leases),
    objects: new Map<string, Buffer>(),
  };
}
