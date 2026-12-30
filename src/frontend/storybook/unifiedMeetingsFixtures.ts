import { z } from "zod";
import type { MeetingSummaryRow } from "../pages/library/types";
import type { MeetingEvent } from "../../types/meetingTimeline";

export const unifiedUser = {
  id: "fixture-user",
  username: "Alex",
  avatar: null,
};
export const unifiedGuilds = [
  { id: "engineering", name: "Engineering HQ", canManage: true },
  { id: "community", name: "Community Studio", canManage: false },
];
export type UnifiedScenario =
  "mixed" | "empty" | "long" | "loading" | "error" | "chapters";
export function unifiedRows(): MeetingSummaryRow[] {
  return [
    ["engineering", "Engineering HQ", "Engineering planning"],
    ["community", "Community Studio", "Community workshop"],
    ["personal:fixture-user", "Personal recordings", "Personal interview"],
    ["personal:colleague", "Personal recordings", "Shared interview"],
    ["community", "Community Studio", "Project review"],
  ].map(([serverId, serverName, meetingName], index) => ({
    id: `record-${index}`,
    meetingId: `session-${index}`,
    serverId,
    serverName,
    channelId: `channel-${index}`,
    channelName: "Planning",
    meetingName,
    timestamp: "2024-12-31T12:00:00.000Z",
    duration: 1800,
    tags: ["Planning"],
    notes: "",
    summarySentence: "Decisions and next steps from the conversation.",
    audioAvailable: false,
    transcriptAvailable: true,
  }));
}
const inputSchema = z.object({
  limit: z.number().optional(),
  cursor: z.string().nullish(),
  meetingId: z.string().optional(),
  browse: z
    .object({
      scope: z.object({ kind: z.string(), serverId: z.string().optional() }),
      attendedOnly: z.boolean().optional(),
    })
    .optional(),
});
export function unifiedInput(url: URL, path: string) {
  const paths = decodeURIComponent(url.pathname.split("/trpc/")[1] ?? "").split(
    ",",
  );
  const body: unknown = JSON.parse(url.searchParams.get("input") ?? "{}");
  const slots = z.record(z.string(), z.unknown()).parse(body);
  const value =
    url.searchParams.get("batch") === "1"
      ? slots[String(paths.indexOf(path))]
      : body;
  return inputSchema.parse(value ?? {});
}
function scenarioRows(scenario: UnifiedScenario) {
  let rows = scenario === "empty" ? [] : unifiedRows();
  if (scenario === "long")
    rows = Array.from({ length: 40 }, (_, index) => ({
      ...unifiedRows()[0],
      id: `long-${index}`,
      meetingId: `long-session-${index}`,
      meetingName: `Planning session ${index + 1}`,
    }));
  return rows;
}
function filteredRows(
  input: ReturnType<typeof unifiedInput>,
  scenario: UnifiedScenario,
) {
  let rows = scenarioRows(scenario);
  const scope = input.browse?.scope;
  if (scope?.kind === "personal")
    rows = rows.filter((row) => row.serverId?.startsWith("personal:"));
  if (scope?.kind === "guild")
    rows = rows.filter((row) => row.serverId === scope.serverId);
  // Synthetic transport fixtures represent authorized backend results. Attendance
  // policy itself is exercised by the service tests, not reimplemented here.
  if (input.browse?.attendedOnly)
    rows = rows.filter((row) =>
      ["record-1", "record-3", "record-4"].includes(row.id),
    );
  return rows;
}
export function unifiedBrowse(url: URL, scenario: UnifiedScenario = "mixed") {
  const input = unifiedInput(url, "meetings.myList");
  const rows = filteredRows(input, scenario);
  const scope = input.browse?.scope;
  const paging =
    scenario === "mixed" &&
    scope?.kind === "all" &&
    !input.browse?.attendedOnly;
  const meetings = paging
    ? input.cursor
      ? rows.slice(3)
      : rows.slice(0, 3)
    : rows;
  const hasMore = paging && !input.cursor;
  return {
    meetings,
    hasMore,
    discoveryComplete: !hasMore,
    nextCursor: hasMore ? "page-two" : null,
  };
}
export function unifiedDetail(url?: URL, scenario?: UnifiedScenario) {
  const id = url ? unifiedInput(url, "meetings.detail").meetingId : undefined;
  return {
    meeting: {
      ...unifiedRows()[0],
      id: id ?? "record-0",
      status: "complete",
      notesVersion: 1,
      notes: Array.from(
        { length: 50 },
        (_, index) =>
          `- Decision ${index + 1}: confirm the owner and next step.`,
      ).join("\n"),
      attendees: ["Alex", "Jordan"],
      events: [],
      audioAccessEnabled: false,
      transcriptAccessEnabled: true,
      ...(scenario === "chapters" ? chapterFixture : {}),
    },
  };
}

const chapterEvents: MeetingEvent[] = [
  {
    id: "opening-line",
    type: "voice",
    speaker: "Alex",
    time: "0:12",
    text: "Let's start with the project brief.",
    offsetSeconds: 12,
  },
  ...Array.from({ length: 12 }, (_, index): MeetingEvent => ({
    id: `chapter-chat-${index}`,
    type: "chat",
    speaker: "Jordan",
    time: "0:12",
    text:
      index === 0
        ? `https://example.com/plan/${"a".repeat(180)}`
        : `Planning comment ${index + 1}`,
    offsetSeconds: 12.1 + index * 0.02,
  })),
  {
    id: "handoff-line",
    type: "voice",
    speaker: "Alex",
    time: "0:12",
    text: "We can hand off the review tomorrow.",
    offsetSeconds: 12.4,
    speechRanges: [{ start: 12.5, end: 13.15 }],
  },
];

const chapterFixture = {
  audioAvailable: true,
  audioAccessEnabled: true,
  audioUrl: "/mock-audio.wav",
  audioStartOffsetSeconds: 12,
  chapters: [
    { title: "Project brief", seconds: 0 },
    { title: "Review handoff", seconds: 0.5 },
  ],
  events: chapterEvents,
};
