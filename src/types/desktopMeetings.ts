import type { ImportedNotesSource } from "../utils/importedNotes";
import type { MeetingChapter } from "./meetingChapters";
import type { MeetingBrowseFilters } from "./meetingBrowseFilters";

/** The renderer never receives an OAuth token, storage key or private attachment URL. */
export type DesktopServer = { id: string; name: string };

export type DesktopMeetingKey = {
  serverId: string;
  id: string;
};

export type DesktopMeeting = DesktopMeetingKey & {
  meetingId?: string;
  serverName: string;
  channelName: string;
  channelId: string;
  personal: boolean;
  status: string;
  timestamp: string;
  duration: number;
  tags: string[];
  title: string;
  summary?: string;
  archived: boolean;
  captureNotice?: string;
};

export type DesktopNoteHit = {
  key: DesktopMeetingKey;
  title: string;
  source: string;
  archived: boolean;
  startedAt: string;
  excerpt: string;
};

export type DesktopNoteResults = {
  hits: DesktopNoteHit[];
  nextCursor: string | null;
  partial: boolean;
  keywordOnly: boolean;
};

export type DesktopMeetingPage = {
  actionsAvailable?: boolean;
  searchAvailable?: boolean;
  meetings: DesktopMeeting[];
  nextCursor: string | null;
  servers: DesktopServer[];
};

export type DesktopTurn = {
  id: string;
  time: string;
  speaker?: string;
  text: string;
  type: string;
  offsetSeconds?: number;
  speechRanges?: { start: number; end: number }[];
  draft?: boolean;
};

export type DesktopEditState = {
  contentRevision: number;
  notesVersion: number;
  accessVersion: number;
  archived: boolean;
};

export type PersonalMeetingChange =
  | { kind: "rename"; name: string }
  | { kind: "tags"; tags: string[]; expectedTags: string[] }
  | { kind: "archive"; archived: boolean }
  | ({
      kind: "notes";
      mode: "replace" | "append";
      notes: string;
    } & ImportedNotesSource);

export type PersonalMeetingReceipt = {
  tags?: string[];
  title?: string;
  notes?: string;
  edit: DesktopEditState;
};

export type DesktopDelivery = {
  desiredRevision: number;
  status:
    "unpublished" | "synced" | "pending" | "uncertain" | "blocked" | "held";
};

export type DesktopMeetingDetails = {
  delivery?: DesktopDelivery;
  askLinkAvailable?: boolean;
  actionsAvailable?: boolean;
  notesVersion?: number;
  personalShares?: { people: number; servers: number };
  edit?: DesktopEditState;
  notes: string;
  captureNotice?: string;
  recoveryNotice?: string;
  summary?: string;
  title: string;
  status: string;
  timestamp: string;
  duration: number;
  tags: string[];
  attendees: string[];
  transcriptEnabled: boolean;
  audioAvailable: boolean;
  meetingId?: string;
  personal: boolean;
};

export type DesktopTimeline = {
  events: DesktopTurn[];
  fallbackText?: string;
  chapters?: MeetingChapter[];
  audioStartOffsetSeconds?: number;
};

export type DesktopLivePage = {
  events: DesktopTurn[];
  nextAfterEventId?: string;
  hasMore: boolean;
};

export type DesktopLibraryFilter = MeetingBrowseFilters & {
  range: "all" | "today" | "past_7_days" | "custom";
  startDate?: string;
  endDate?: string;
  archivedOnly: boolean;
  includeArchived?: boolean;
  tags?: string[];
};

export type DesktopMeetingRequests = {
  browse: DesktopLibraryFilter & {
    cursor?: string;
    timeZoneOffsetMinutes: number;
  };
  search: {
    text: string;
    scope: DesktopLibraryFilter["scope"];
    includeArchived: boolean;
    cursor?: string;
  };
  detail: DesktopMeetingKey;
  transcript: DesktopMeetingKey;
  live: { serverId: string; meetingId: string; afterEventId?: string };
};

export type DesktopMeetingResponses = {
  browse: DesktopMeetingPage;
  search: DesktopNoteResults;
  detail: DesktopMeetingDetails;
  transcript: DesktopTimeline;
  live: DesktopLivePage;
};
