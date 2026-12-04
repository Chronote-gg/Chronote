import type { MeetingUpdatePublicDelivery } from "../../services/meetingUpdateStatus";
import { format } from "date-fns";
import {
  resolveCaptureStatus,
  type MeetingCapturePresentation,
} from "../../utils/meetingCaptureNotice";
import type { MeetingChapter } from "../../types/meetingChapters";
import type { MeetingEvent } from "../../types/meetingTimeline";
import type { MeetingStatus } from "../../types/meetingLifecycle";
import type { MeetingProcessingOutcome } from "../../types/meetingProcessing";

const MS_PER_DAY = 1000 * 60 * 60 * 24;
const MS_PER_HOUR = 1000 * 60 * 60;
const MS_PER_MINUTE = 1000 * 60;
const SUMMARY_CUTOFF = 180;
const RECENT_LABEL_MAX_DAYS = 7;

export type MeetingDetails = MeetingCapturePresentation & {
  id: string;
  meetingId: string;
  title: string;
  meetingName?: string;
  summary: string;
  summaryLabel?: string;
  summaryFeedback?: "up" | "down" | null;
  notes: string;
  dateLabel: string;
  recencyLabel?: string;
  durationLabel: string;
  tags: string[];
  channel: string;
  audioUrl?: string | null;
  audioAccessEnabled: boolean;
  audioStartOffsetSeconds?: number;
  chapters?: MeetingChapter[];
  chaptersAvailable?: boolean;
  chaptersHidden?: boolean;
  transcriptAccessEnabled: boolean;
  archivedAt?: string | null;
  attendees: string[];
  decisions: string[];
  actions: string[];
  events: MeetingEvent[];
  status?: MeetingStatus;
  processing?: MeetingProcessingOutcome;
  updateDelivery?: MeetingUpdatePublicDelivery;
};

export type MeetingDetailInput = MeetingCapturePresentation & {
  id: string;
  meetingId: string;
  channelId: string;
  channelName?: string | null;
  timestamp: string;
  duration: number;
  tags?: string[];
  notes?: string | null;
  notesDelta?: unknown | null;
  notesVersion?: number | null;
  notesChannelId?: string | null;
  notesMessageId?: string | null;
  transcript?: string | null;
  transcriptAccessEnabled?: boolean;
  ownershipScope?: "guild" | "personal";
  ownerUserId?: string | null;
  personalShareManageable?: boolean;
  chaptersPendingAudio?: boolean;
  meetingName?: string | null;
  summarySentence?: string | null;
  summaryLabel?: string | null;
  summaryFeedback?: "up" | "down" | null;
  audioUrl?: string | null;
  audioAccessEnabled?: boolean;
  audioStartOffsetSeconds?: number;
  chapters?: MeetingChapter[];
  chaptersAvailable?: boolean;
  chaptersHidden?: boolean;
  archivedAt?: string | null;
  attendees?: string[];
  events?: MeetingEvent[];
  status?: MeetingStatus;
  processing?: MeetingProcessingOutcome;
  updateDelivery?: MeetingUpdatePublicDelivery;
};

export type MeetingFilterItem = {
  title: string;
  summary: string;
  tags: string[];
  channelId: string;
  timestamp: string;
};

export type MeetingFilterOptions = {
  query: string;
  selectedTags: string[];
  selectedChannel: string | null;
  selectedRange: string;
  nowMs?: number;
};

export const formatChannelLabel = (name?: string, fallback?: string) => {
  const raw = name ?? fallback ?? "Unknown channel";
  return raw.startsWith("#") ? raw : `#${raw}`;
};

export const formatDurationLabel = (seconds: number) => {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const totalMinutes = Math.max(1, Math.floor(safeSeconds / 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  }
  return `${minutes}m`;
};

export const formatMeetingDurationLabel = (
  meeting: Pick<MeetingDetailInput, "capture" | "duration">,
) =>
  meeting.capture?.kind === "interrupted" && !meeting.capture.endedAt
    ? "Unknown duration"
    : formatDurationLabel(meeting.duration);

export const deriveMeetingSummary = (
  meeting: Pick<MeetingDetailInput, "notes" | "summarySentence" | "recovery">,
) =>
  meeting.recovery && !meeting.notes?.trim() && !meeting.summarySentence?.trim()
    ? ""
    : deriveSummary(meeting.notes ?? "", meeting.summarySentence);

export const formatDateLabel = (timestamp: string) => {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return "Unknown date";
  }
  return format(date, "MMM d, yyyy");
};

export const formatRelativeRecencyLabel = (
  timestamp: string,
  nowMs = Date.now(),
) => {
  const meetingMs = Date.parse(timestamp);
  if (!Number.isFinite(meetingMs)) return undefined;
  const diffMs = Math.max(0, nowMs - meetingMs);
  if (diffMs >= RECENT_LABEL_MAX_DAYS * MS_PER_DAY) return undefined;
  if (diffMs < MS_PER_MINUTE) return "Just now";
  if (diffMs < MS_PER_HOUR) {
    return `${Math.floor(diffMs / MS_PER_MINUTE)}m ago`;
  }
  if (diffMs < MS_PER_DAY) {
    return `${Math.floor(diffMs / MS_PER_HOUR)}h ago`;
  }
  if (diffMs < 2 * MS_PER_DAY) return "Yesterday";
  return `${Math.floor(diffMs / MS_PER_DAY)}d ago`;
};

export const formatDateTimeLabel = (timestamp: string | Date) => {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return "Unknown date";
  }
  return format(date, "PPpp");
};

export const normalizeNotes = (notes: string) =>
  notes.replace(/\r/g, "").trim();

const stripLinePrefix = (line: string) =>
  line
    .replace(/^[-*#\s]+/, "")
    .replace(/^\d+[.)]\s*/, "")
    .trim();

export const resolveMeetingTitle = (params: {
  meetingName?: string | null;
  summaryLabel?: string | null;
  summarySentence?: string | null;
  channelLabel: string;
}) => {
  const meetingName = params.meetingName?.trim();
  if (meetingName) return meetingName;
  const summaryLabel = params.summaryLabel?.trim();
  if (summaryLabel) return summaryLabel;
  const summarySentence = params.summarySentence?.trim();
  if (summarySentence) return summarySentence;
  return `Meeting in ${params.channelLabel.replace(/^#/, "")}`;
};

export const deriveSummary = (
  notes: string,
  summarySentence?: string | null,
) => {
  if (summarySentence && summarySentence.trim().length > 0) {
    return summarySentence.trim();
  }
  const normalized = normalizeNotes(notes);
  if (!normalized) {
    return "Notes will appear after the meeting is processed.";
  }
  const lines = normalized
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const summaryLine = lines.find((line) =>
    stripLinePrefix(line).toLowerCase().includes("summary"),
  );
  if (summaryLine) {
    return stripLinePrefix(summaryLine).replace(/^summary[:\s-]*/i, "");
  }
  const singleLine = lines.join(" ").replace(/\s+/g, " ");
  if (singleLine.length <= SUMMARY_CUTOFF) {
    return singleLine;
  }
  return `${singleLine.slice(0, SUMMARY_CUTOFF)}...`;
};

const normalizeQuery = (query: string) => query.trim().toLowerCase();

const parseRangeDays = (value: string) => {
  if (!value || value === "all") return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
};

const matchesQuery = (item: MeetingFilterItem, needle: string) => {
  if (!needle) return true;
  const text = `${item.title} ${item.summary}`.toLowerCase();
  return text.includes(needle);
};

const matchesTags = (item: MeetingFilterItem, selectedTags: string[]) => {
  if (selectedTags.length === 0) return true;
  return selectedTags.every((tag) => item.tags.includes(tag));
};

const matchesChannel = (item: MeetingFilterItem, channelId: string | null) => {
  if (!channelId) return true;
  return item.channelId === channelId;
};

const matchesRange = (
  item: MeetingFilterItem,
  rangeDays: number | null,
  nowMs: number,
) => {
  if (!rangeDays) return true;
  const ts = Date.parse(item.timestamp);
  if (!Number.isFinite(ts)) return true;
  const diffDays = (nowMs - ts) / MS_PER_DAY;
  return diffDays <= rangeDays;
};

export const filterMeetingItems = <T extends MeetingFilterItem>(
  meetingItems: T[],
  options: MeetingFilterOptions,
) => {
  const needle = normalizeQuery(options.query);
  const rangeDays = parseRangeDays(options.selectedRange);
  const nowMs = options.nowMs ?? Date.now();

  return meetingItems.filter(
    (item) =>
      matchesQuery(item, needle) &&
      matchesTags(item, options.selectedTags) &&
      matchesChannel(item, options.selectedChannel) &&
      matchesRange(item, rangeDays, nowMs),
  );
};

export const resolveDetailErrorMessage = (error: unknown) => {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return "Unable to load meeting details right now.";
};

const resolveSummaryLabel = (value?: string | null) => value ?? undefined;

const resolveNotes = (notes?: string | null) =>
  notes && notes.trim().length > 0 ? notes : "No notes recorded.";

const resolveTags = (tags?: string[]) => tags ?? [];

const resolveAttendees = (attendees?: string[]) =>
  attendees && attendees.length > 0 ? attendees : ["Unknown"];

const resolveEvents = (events?: MeetingEvent[]) => events ?? [];

const resolveDisplayContent = (detail: MeetingDetailInput) => {
  const rawNotes = detail.notes ?? "";
  return {
    summary:
      (detail.processing || detail.recovery) &&
      !rawNotes.trim() &&
      !detail.summarySentence?.trim()
        ? ""
        : deriveSummary(rawNotes, detail.summarySentence),
    notes:
      detail.processing || detail.recovery
        ? rawNotes
        : resolveNotes(detail.notes),
  };
};

export const buildMeetingDetails = (
  detail: MeetingDetailInput,
  channelNameMap: Map<string, string>,
): MeetingDetails => {
  const channelLabel = formatChannelLabel(
    channelNameMap.get(detail.channelId) ?? detail.channelName ?? undefined,
    detail.channelId,
  );

  const title = resolveMeetingTitle({
    meetingName: detail.meetingName,
    summaryLabel: detail.summaryLabel,
    summarySentence: detail.summarySentence,
    channelLabel,
  });

  return {
    id: detail.id,
    meetingId: detail.meetingId,
    title,
    meetingName: detail.meetingName ?? undefined,
    ...resolveDisplayContent(detail),
    summaryLabel: resolveSummaryLabel(detail.summaryLabel),
    summaryFeedback: detail.summaryFeedback ?? null,
    dateLabel: formatDateLabel(detail.timestamp),
    recencyLabel: formatRelativeRecencyLabel(detail.timestamp),
    durationLabel: formatMeetingDurationLabel(detail),
    tags: resolveTags(detail.tags),
    channel: channelLabel,
    audioUrl: detail.audioUrl ?? null,
    audioAccessEnabled: detail.audioAccessEnabled !== false,
    audioStartOffsetSeconds: detail.audioStartOffsetSeconds,
    chapters: detail.chapters,
    chaptersAvailable: detail.chaptersAvailable,
    chaptersHidden: detail.chaptersHidden,
    transcriptAccessEnabled: detail.transcriptAccessEnabled !== false,
    archivedAt: detail.archivedAt ?? null,
    attendees: resolveAttendees(detail.attendees),
    decisions: [],
    actions: [],
    events: resolveEvents(detail.events),
    status: resolveCaptureStatus(detail),
    capture: detail.capture,
    captureCoverage: detail.captureCoverage,
    captureNotice: detail.captureNotice,
    recovery: detail.recovery,
    recoveryNotice: detail.recoveryNotice,
    processing: detail.processing,
    updateDelivery: detail.updateDelivery,
  };
};

export const processingPanelProps = (
  meeting: MeetingDetails,
): Pick<
  MeetingCapturePresentation,
  | "processing"
  | "capture"
  | "captureCoverage"
  | "captureNotice"
  | "recovery"
  | "recoveryNotice"
> => ({
  processing: meeting.processing,
  capture: meeting.capture,
  captureCoverage: meeting.captureCoverage,
  captureNotice: meeting.captureNotice,
  recovery: meeting.recovery,
  recoveryNotice: meeting.recoveryNotice,
});

export const resolveRenameDraft = (meeting: {
  meetingName?: string;
  summaryLabel?: string;
}) => {
  if (meeting.meetingName != null && meeting.meetingName !== "") {
    return meeting.meetingName;
  }
  if (meeting.summaryLabel != null && meeting.summaryLabel !== "") {
    return meeting.summaryLabel;
  }
  return "";
};
