import type { Response } from "express";
import {
  notesSearch,
  notesSearchAvailable,
  searchDesktopNotes,
} from "./desktopMeetingSearch";
import { projectMeetingUpdateDelivery } from "../services/meetingUpdateStatus";
import { desktopEditState } from "./desktopMeetingEdits";
import { z } from "zod";
import {
  listMcpMyMeetings,
  listMcpServersForUser,
  McpMeetingAccessError,
} from "../services/mcpMeetingService";
import {
  getMcpLiveMeetingTranscript,
  McpMeetingControlError,
} from "../services/mcpMeetingControlService";
import { getMeetingHistoryService } from "../services/meetingHistoryService";
import { ensureMcpMeetingAccess } from "../services/mcpMeetingAccess";
import { meetingBrowseFiltersSchema } from "../services/meetingBrowseCursor";
import { resolveMeetingArtifactAccess } from "../services/meetingArtifactAccessService";
import { createMeetingMentionReplacer } from "../services/meetingMentionService";
import { resolveMeetingAttendees } from "../services/meetingSharePayloadService";
import {
  buildMeetingTimelineEventsFromHistory,
  checkpointRecordingStartOffset,
} from "../services/meetingTimelineService";
import {
  fetchJsonFromS3,
  getStoredObjectMetadata,
} from "../services/storageService";
import { projectMeetingAudio } from "../services/meetingAudioProjection";
import {
  isPersonalMeeting,
  resolveMeetingOwnerUserId,
} from "../utils/meetingOwnership";
import type { MeetingHistory } from "../types/db";
import { verifiedMeetingChapters } from "../services/meetingChapters";
import {
  projectMeetingCapture,
  resolveCaptureStatus,
} from "../utils/meetingCaptureNotice";
import { myMeetingsInputFields } from "../types/myMeetingsInput";
import type { ChatEntry } from "../types/chat";
import type { TranscriptPayload } from "../types/transcript";
import type {
  DesktopMeetingDetails,
  DesktopMeetingPage,
  DesktopTimeline,
  DesktopLivePage,
} from "../types/desktopMeetings";

const name = z.string().min(1).max(256);
const lookup = { serverId: name, id: name };
const audioRequest = z.strictObject(lookup);
const browse = z.strictObject({
  kind: z.literal("browse"),
  scope: meetingBrowseFiltersSchema.shape.scope,
  attendedOnly: z.boolean(),
  range: z.enum(["all", "today", "past_7_days", "custom"]),
  startDate: myMeetingsInputFields.startDate,
  endDate: myMeetingsInputFields.endDate,
  timeZoneOffsetMinutes: myMeetingsInputFields.timeZoneOffsetMinutes,
  archivedOnly: z.boolean(),
  includeArchived: z.boolean().optional(),
  channelId: name.optional(),
  tags: z.array(z.string().min(1).max(100)).max(20).optional(),
  cursor: z.string().min(1).max(65536).optional(),
});
const live = z.strictObject({
  kind: z.literal("live"),
  serverId: name,
  meetingId: name,
  afterEventId: z.string().min(1).max(1024).optional(),
});
const request = z.discriminatedUnion("kind", [
  browse,
  notesSearch,
  z.strictObject({ kind: z.literal("detail"), ...lookup }),
  z.strictObject({ kind: z.literal("transcript"), ...lookup }),
  live,
]);

const titleFor = (item: { meetingName?: string; summaryLabel?: string }) =>
  item.meetingName?.trim() || item.summaryLabel?.trim() || "Untitled meeting";

async function listMeetings(
  userId: string,
  input: z.infer<typeof browse>,
): Promise<DesktopMeetingPage> {
  const {
    scope,
    attendedOnly,
    range,
    startDate,
    endDate,
    archivedOnly,
    includeArchived,
    channelId,
    timeZoneOffsetMinutes,
    tags,
    cursor,
  } = input;
  const page = await listMcpMyMeetings({
    userId,
    mode: "accessible",
    browse: { scope, attendedOnly, channelId },
    limit: 30,
    range,
    startDate,
    endDate,
    archivedOnly,
    includeArchived,
    timeZoneOffsetMinutes,
    tags,
    cursor,
  });
  const servers = cursor ? [] : await listMcpServersForUser(userId);
  return {
    searchAvailable: notesSearchAvailable(),
    actionsAvailable: true,
    servers: servers.map(({ id, name }) => ({ id, name })),
    nextCursor: page.nextCursor,
    meetings: page.meetings.map((item) => ({
      id: item.id,
      meetingId: item.meetingId,
      serverId: item.serverId,
      serverName: item.serverName,
      personal: item.ownershipScope === "personal",
      channelId: item.channelId,
      channelName: item.channelName,
      title: titleFor(item),
      summary: item.summarySentence,
      status: item.status,
      timestamp: item.timestamp,
      duration: item.duration,
      tags: item.tags,
      archived: Boolean(item.archivedAt),
      captureNotice: item.captureNotice,
    })),
  };
}

async function loadMeeting(userId: string, guildId: string, id: string) {
  const history = await getMeetingHistoryService(guildId, id);
  if (!history)
    throw new McpMeetingAccessError("Meeting unavailable.", "not_found");
  await ensureMcpMeetingAccess({
    guildId,
    meeting: history,
    userId,
    restricted: false,
  });
  const access = await resolveMeetingArtifactAccess(history);
  return { history, access };
}

function sharingCounts(history: MeetingHistory, userId: string) {
  if (
    !isPersonalMeeting(history) ||
    resolveMeetingOwnerUserId(history) !== userId
  )
    return;
  const people = new Set<string>();
  const servers = new Set<string>();
  for (const grant of history.accessGrants ?? []) {
    if (grant.targetType === "user") people.add(grant.userId);
    else servers.add(grant.guildId);
  }
  return { people: people.size, servers: servers.size };
}

async function detail(
  userId: string,
  guildId: string,
  id: string,
): Promise<DesktopMeetingDetails> {
  const { history, access } = await loadMeeting(userId, guildId, id);
  const mentions = await createMeetingMentionReplacer(history);
  const { captureNotice, recoveryNotice } = projectMeetingCapture(history);
  const personal = isPersonalMeeting(history);
  const status = resolveCaptureStatus(history);
  const { desiredRevision, status: deliveryStatus } =
    projectMeetingUpdateDelivery(history);
  return {
    delivery: { desiredRevision, status: deliveryStatus },
    captureNotice,
    recoveryNotice,
    edit: desktopEditState(history, userId),
    personalShares: sharingCounts(history, userId),
    title: titleFor(history),
    summary: history.summarySentence
      ? mentions.toText(history.summarySentence)
      : undefined,
    notes: mentions.toMarkdown(history.notes ?? ""),
    status,
    timestamp: history.timestamp,
    duration: history.duration,
    tags: history.tags ?? [],
    meetingId: history.meetingId,
    personal,
    askLinkAvailable: !personal && status === "complete",
    actionsAvailable: true,
    notesVersion: history.notesVersion ?? 1,
    attendees: resolveMeetingAttendees(history),
    transcriptEnabled: access.transcriptAccessEnabled,
    audioAvailable: access.audioAccessEnabled && Boolean(history.audioS3Key),
  };
}

async function transcript(
  userId: string,
  guildId: string,
  id: string,
): Promise<DesktopTimeline> {
  const { history, access } = await loadMeeting(userId, guildId, id);
  if (!access.transcriptAccessEnabled) {
    throw new McpMeetingAccessError(
      "Transcript unavailable.",
      "artifact_unavailable",
    );
  }
  const [payload, chatEntries, mentions] = await Promise.all([
    history.transcriptS3Key
      ? fetchJsonFromS3<TranscriptPayload>(history.transcriptS3Key)
      : undefined,
    history.chatS3Key
      ? fetchJsonFromS3<ChatEntry[]>(history.chatS3Key)
      : undefined,
    createMeetingMentionReplacer(history),
  ]);
  const events = buildMeetingTimelineEventsFromHistory({
    history,
    transcriptPayload: payload,
    chatEntries,
  });
  const text = payload?.text || history.transcript;
  const chapters =
    access.audioAccessEnabled && history.audioS3Key
      ? verifiedMeetingChapters(history)
      : [];
  return {
    audioStartOffsetSeconds: chapters.length
      ? checkpointRecordingStartOffset(history)
      : undefined,
    chapters: chapters.map(({ title, seconds }) => ({
      title: mentions.toText(title),
      seconds,
    })),
    events: events
      .filter((event) => event.id !== "bot:transcript-unavailable")
      .map(
        ({ id, type, speaker, time, text, offsetSeconds, speechRanges }) => ({
          id,
          type,
          speaker,
          time,
          text: mentions.toText(text),
          offsetSeconds,
          speechRanges,
        }),
      ),
    fallbackText:
      !payload?.segments?.some((s) => s.text?.trim()) && text
        ? mentions.toText(text)
        : undefined,
  };
}

async function readLive(
  userId: string,
  input: z.infer<typeof live>,
): Promise<DesktopLivePage> {
  const { serverId, meetingId, afterEventId } = input;
  const snapshot = await getMcpLiveMeetingTranscript({
    userId,
    request: { serverId, meetingId, afterEventId, limit: 100 },
  });
  const result = snapshot.result;
  if (
    snapshot.queueStatus !== "completed" ||
    !result ||
    !("events" in result) ||
    result.meetingId !== meetingId ||
    result.serverId !== serverId
  ) {
    throw new McpMeetingControlError("failed", "Live transcript unavailable.");
  }
  return {
    events: result.events.map(({ id, type, time, speaker, text }) => ({
      id,
      type,
      time,
      speaker,
      text,
    })),
    hasMore: result.hasMore,
    nextAfterEventId: result.nextAfterEventId,
  };
}

async function read(userId: string, input: z.infer<typeof request>) {
  switch (input.kind) {
    case "search":
      return searchDesktopNotes(userId, input);
    case "browse":
      return listMeetings(userId, input);
    case "detail":
      return detail(userId, input.serverId, input.id);
    case "transcript":
      return transcript(userId, input.serverId, input.id);
    case "live":
      return readLive(userId, input);
  }
}

async function playback(
  userId: string,
  { serverId, id }: z.infer<typeof audioRequest>,
) {
  const { history, access } = await loadMeeting(userId, serverId, id);
  if (!access.audioAccessEnabled || !history.audioS3Key)
    throw new McpMeetingAccessError(
      "Audio unavailable.",
      "artifact_unavailable",
    );
  const metadata = await getStoredObjectMetadata(history.audioS3Key);
  if (!metadata?.contentLength)
    throw new McpMeetingAccessError(
      "Audio unavailable.",
      "artifact_unavailable",
    );
  const { audioUrl, audioStartOffsetSeconds } = await projectMeetingAudio(
    history,
    access,
    (title) => title,
  );
  if (!audioUrl) throw new Error("Audio unavailable.");
  return {
    audioUrl,
    audioStartOffsetSeconds,
    contentLength: metadata.contentLength,
  };
}

// A playback grant carries a signed storage URL. It must never be a query
// accepted by the renderer's generic read_desktop_meetings command.
export function serveDesktopAudio(
  res: Response,
  userId: string,
  body: unknown,
) {
  return serveRead(res, audioRequest.safeParse(body), (input) =>
    playback(userId, input),
  );
}

export function serveDesktopMeetings(
  res: Response,
  userId: string,
  body: unknown,
) {
  return serveRead(res, request.safeParse(body), (input) =>
    read(userId, input),
  );
}

async function serveRead<T>(
  res: Response,
  input: z.ZodSafeParseResult<T>,
  resolve: (input: T) => Promise<unknown>,
) {
  res.set("Cache-Control", "private, no-store");
  if (!input.success) {
    res.status(400).json({ error: "invalid_request" });
    return;
  }
  try {
    res.json(await resolve(input.data));
  } catch (error) {
    if (error instanceof McpMeetingAccessError) {
      if (error.code === "rate_limited")
        res.status(429).json({ error: "rate_limited" });
      else if (error.code === "bad_request")
        res.status(400).json({ error: "invalid_request" });
      else res.status(404).json({ error: "meeting_unavailable" });
      return;
    }
    if (error instanceof McpMeetingControlError) {
      res.status(409).json({ error: "live_unavailable" });
      return;
    }
    res.status(503).json({ error: "temporarily_unavailable" });
  }
}
