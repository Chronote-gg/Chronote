import {
  buildMeetingDetails,
  formatRelativeRecencyLabel,
} from "../meetingLibrary";

describe("buildMeetingDetails", () => {
  it("keeps classified empty notes empty and passes processing through", () => {
    const result = buildMeetingDetails(
      {
        id: "channel#2026-09-16T00:00:00Z",
        meetingId: "meeting-1",
        channelId: "channel",
        timestamp: "2026-09-16T00:00:00Z",
        duration: 60,
        notes: "",
        processing: { transcription: "empty", notes: "skipped" },
      },
      new Map(),
    );

    expect(result.notes).toBe("");
    expect(result.summary).toBe("");
    expect(result.processing?.transcription).toBe("empty");
  });

  it("retains the legacy unavailable fallback", () => {
    const result = buildMeetingDetails(
      {
        id: "channel#2026-09-16T00:00:00Z",
        meetingId: "meeting-1",
        channelId: "channel",
        timestamp: "2026-09-16T00:00:00Z",
        duration: 60,
        notes: "",
      },
      new Map(),
    );

    expect(result.notes).toBe("No notes recorded.");
    expect(result.processing).toBeUndefined();
  });
  const channelMap = new Map([["voice-1", "General"]]);

  const weeklyMeeting = (summary: string) => ({
    id: "voice-1#2025-12-31T12:00:00.000Z",
    meetingId: "meeting-1",
    channelId: "voice-1",
    timestamp: "2025-12-31T12:00:00.000Z",
    duration: 1200,
    tags: ["weekly"],
    notes: `Summary: ${summary}`,
    summarySentence: summary,
    summaryLabel: "Weekly sync",
  });

  it.each([
    {
      name: "preserves summary feedback from detail payload",
      feedback: "up",
      summary: "All good.",
    },
    {
      name: "preserves down feedback from detail payload",
      feedback: "down",
      summary: "Needs changes.",
    },
  ] as const)("$name", ({ feedback, summary }) => {
    const detail = { ...weeklyMeeting(summary), summaryFeedback: feedback };

    const result = buildMeetingDetails(detail, channelMap);

    expect(result.summaryFeedback).toBe(feedback);
  });

  it("defaults summary feedback to null when omitted", () => {
    const detail = weeklyMeeting("All good.");

    const result = buildMeetingDetails(detail, channelMap);

    expect(result.summaryFeedback).toBeNull();
  });
});

describe("formatRelativeRecencyLabel", () => {
  const nowMs = Date.parse("2026-01-08T12:00:00.000Z");

  it("formats recent meetings for quick scanning", () => {
    expect(formatRelativeRecencyLabel("2026-01-08T10:00:00.000Z", nowMs)).toBe(
      "2h ago",
    );
    expect(formatRelativeRecencyLabel("2026-01-07T12:00:00.000Z", nowMs)).toBe(
      "Yesterday",
    );
    expect(formatRelativeRecencyLabel("2026-01-05T12:00:00.000Z", nowMs)).toBe(
      "3d ago",
    );
  });

  it("omits labels for older or invalid timestamps", () => {
    expect(
      formatRelativeRecencyLabel("2026-01-01T12:00:00.000Z", nowMs),
    ).toBeUndefined();
    expect(formatRelativeRecencyLabel("not-a-date", nowMs)).toBeUndefined();
  });
});
