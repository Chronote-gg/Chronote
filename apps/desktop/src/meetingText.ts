import type {
  DesktopMeetingDetails,
  DesktopTimeline,
  DesktopTurn,
} from "../../../src/types/desktopMeetings";

export function transcriptTurns(page: DesktopTimeline): DesktopTurn[] {
  return page.fallbackText
    ? [
        {
          id: "original",
          type: "voice",
          text: page.fallbackText,
          time: "",
          speaker: "Transcript",
        },
        ...page.events,
      ]
    : page.events;
}

export function transcriptText(turns: DesktopTurn[]) {
  return turns
    .map((turn) =>
      [turn.time, turn.speaker, turn.text].filter(Boolean).join(" "),
    )
    .join("\n");
}

function notices(detail: DesktopMeetingDetails) {
  return [detail.captureNotice, detail.recoveryNotice].filter(Boolean);
}

export function notesText(detail: DesktopMeetingDetails) {
  return [...notices(detail), detail.notes].filter(Boolean).join("\n\n");
}

export type CopyFormat = "markdown" | "text" | "json";

export function meetingText(
  format: CopyFormat,
  detail: DesktopMeetingDetails,
  timeline?: DesktopTimeline,
) {
  const {
    title,
    summary,
    duration,
    timestamp,
    notes,
    status,
    tags,
    attendees,
    captureNotice,
    recoveryNotice,
  } = detail;
  if (format === "markdown")
    return (
      ["# " + title, timestamp, summary, notesText(detail)]
        .filter(Boolean)
        .join("\n\n") + "\n"
    );
  if (format === "text") {
    if (!timeline) throw new Error("This transcript is unavailable.");
    return (
      [
        title,
        timestamp,
        ...notices(detail),
        transcriptText(transcriptTurns(timeline)),
      ].join("\n\n") + "\n"
    );
  }
  // Keep credentials, identifiers and future service fields out of a saved copy.
  const meeting = {
    title,
    summary,
    status,
    timestamp,
    duration,
    tags,
    attendees,
    captureNotice,
    recoveryNotice,
    notes,
    ...(timeline
      ? {
          transcript: timeline.fallbackText,
          events: timeline.events.map(
            ({ time, offsetSeconds, type, speaker, text }) => ({
              time,
              offsetSeconds,
              type,
              speaker,
              text,
            }),
          ),
          chapters: timeline.chapters?.map(({ title, seconds }) => ({
            title,
            seconds: seconds + (timeline.audioStartOffsetSeconds ?? 0),
          })),
        }
      : {}),
  };
  return JSON.stringify({ meeting }, null, 2) + "\n";
}
