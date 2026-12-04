import { GUIDED_DEMO_CONTEXT } from "../../src/services/chronoteDemo";
import type { MeetingHistory } from "../../src/types/db";
import { isAutoRecordSetupMeeting } from "../../src/utils/autoRecordSetup";
import { history } from "../services/meetingDelivery.fixture";

const manualMeeting = history({ startReason: "manual_command" });

test("offers setup for a guild meeting started manually with generated notes", () => {
  expect(isAutoRecordSetupMeeting(manualMeeting)).toBe(true);
});

test.each<[string, Partial<MeetingHistory>]>([
  ["personal", { ownershipScope: "personal" }],
  ["auto-recorded", { isAutoRecording: true }],
  ["started by MCP", { startReason: "mcp" }],
  ["archived", { archivedAt: "2026-01-02T00:00:00.000Z" }],
  ["without notes generation", { generateNotes: false }],
  ["with empty notes", { notes: " " }],
  ["with failed notes", { processing: { notes: "failed" } }],
  ["guided demo", { guidedDemo: true }],
  [
    "guided demo started before the marker existed",
    { context: GUIDED_DEMO_CONTEXT },
  ],
])("suppresses setup for a meeting %s", (_description, override) => {
  expect(isAutoRecordSetupMeeting({ ...manualMeeting, ...override })).toBe(
    false,
  );
});
