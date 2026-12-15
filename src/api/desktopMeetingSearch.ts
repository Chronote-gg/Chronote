import { z } from "zod";
import { config } from "../services/configService";
import { meetingBrowseFiltersSchema } from "../services/meetingBrowseCursor";
import { searchMeetingsForUser } from "../services/meetingSearchService";
import {
  listMcpServersForUser,
  McpMeetingAccessError,
} from "../services/mcpMeetingService";
import { checkRateLimit } from "../trpc/rateLimitMiddleware";
import type { DesktopNoteResults } from "../types/desktopMeetings";
import {
  MeetingSearchError,
  type MeetingSearchHit,
} from "../types/meetingSearch";
import {
  isPersonalMeeting,
  PERSONAL_MEETING_SERVER_NAME,
} from "../utils/meetingOwnership";
import { waitForAbortable } from "../utils/waitForAbortable";

export const notesSearch = z.strictObject({
  kind: z.literal("search"),
  text: z.string().trim().min(1).max(256),
  scope: meetingBrowseFiltersSchema.shape.scope,
  includeArchived: z.boolean(),
  cursor: z.string().min(1).max(100000).optional(),
});
type Input = z.infer<typeof notesSearch>;

export const notesSearchAvailable = () =>
  config.search.enabled && Boolean(config.search.meetingIndexArn);

function excerpt(hit: MeetingSearchHit, text: string) {
  const query = text.toLowerCase();
  const lines = hit.notes.split("\n");
  const content = (
    lines.find((line) => line.toLowerCase().includes(query)) ??
    hit.summary?.trim() ??
    lines.find((line) => line.trim()) ??
    ""
  ).trim();
  const at = content.toLowerCase().indexOf(query);
  const near = Math.max(0, at - 60);
  const start = near ? content.lastIndexOf(" ", near) + 1 : 0;
  const from = near - start > 36 ? near : start;
  const end = from + Math.max(220, query.length + 100);
  const stop = content.lastIndexOf(" ", end);
  const to = end < content.length && stop > end - 36 ? stop : end;
  return (
    (from ? "…" : "") +
    content.slice(from, to).trim() +
    (to < content.length ? "…" : "")
  );
}

async function find(
  userId: string,
  input: Input,
  signal: AbortSignal,
): Promise<DesktopNoteResults> {
  const { scope, includeArchived, cursor, text } = input;
  const servers =
    scope.kind === "personal" ? [] : await listMcpServersForUser(userId);
  signal.throwIfAborted();
  const names = new Map(servers.map((s) => [s.id, s.name]));
  if (scope.kind === "guild" && !names.has(scope.serverId))
    throw new McpMeetingAccessError("Server unavailable.", "forbidden");
  const page = await searchMeetingsForUser(
    { userId, scope, serverIds: [...names.keys()] },
    {
      query: text,
      filters: { archive: includeArchived ? "all" : "active" },
      pageSize: 8,
      cursor,
    },
    signal,
  );
  return {
    hits: page.hits.map((hit) => ({
      key: hit.meeting,
      title: hit.title,
      startedAt: hit.startedAt,
      source: isPersonalMeeting({ guildId: hit.meeting.serverId })
        ? PERSONAL_MEETING_SERVER_NAME
        : (names.get(hit.meeting.serverId) ?? "Shared meeting"),
      archived: hit.archived,
      excerpt: excerpt(hit, text),
    })),
    nextCursor: page.nextCursor,
    partial:
      page.coverage.status !== "ready" || Boolean(page.coverage.windowLimited),
    keywordOnly: page.coverage.semanticStatus === "unavailable",
  };
}

export async function searchDesktopNotes(userId: string, input: Input) {
  if (!notesSearchAvailable())
    throw new MeetingSearchError(
      "temporarily_unavailable",
      "Search unavailable.",
    );
  if (!checkRateLimit("desktop-notes-search:" + userId, 60_000, 8))
    throw new McpMeetingAccessError("Try again later.", "rate_limited");
  const signal = AbortSignal.timeout(20_000);
  try {
    return await waitForAbortable(signal, () => find(userId, input, signal));
  } catch (error) {
    if (
      error instanceof MeetingSearchError &&
      ["invalid_argument", "invalid_cursor"].includes(error.code)
    )
      throw new McpMeetingAccessError("Invalid search.", "bad_request");
    throw error;
  }
}
