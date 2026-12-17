/** @jest-environment node */
import { auditMeetingAccess } from "../../src/services/meetingAccessAudit";
test("excludes payloads and tokens from audit events", () => {
  const sink = jest.spyOn(console, "info").mockImplementation(() => undefined);
  try {
    const event = {
      action: "detail" as const,
      actor: "private-actor",
      guildId: "server-key",
      resource: "meeting-key",
      outcome: "allow" as const,
      via: "meeting_role" as const,
      roleId: "private-role",
      version: 3,
      policyRevision: 2,
      transcript: "do not log",
      signedUrl: "sensitive-url",
      token: "session-token",
    };
    auditMeetingAccess(event);
    auditMeetingAccess({ ...event, action: "transcript" });
    const lines = sink.mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(lines[0]).toMatchObject({
      event: "meeting_access",
      action: "detail",
      outcome: "allow",
      via: "meeting_role",
      version: 3,
      policyRevision: 2,
      at: expect.any(String),
    });
    expect(lines[0].actor).toEqual(expect.any(String));
    expect(lines[0].actor).toBe(lines[1].actor);
    expect(JSON.stringify(lines)).not.toMatch(
      /private-actor|private-role|do not log|server-key|meeting-key|sensitive-url|session-token|signedUrl/i,
    );
  } finally {
    sink.mockRestore();
  }
});
