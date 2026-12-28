import type { MeetingRef } from "./meetingSearch";

// Reserved private conversation partition. Discord server IDs are snowflakes.
export const ALL_MEETINGS = "all";

// Existing server conversations identify meetings within that server.
export type AskMeetingSelection = string | MeetingRef;

export function askMeetingKey(selection: AskMeetingSelection) {
  return typeof selection === "string"
    ? selection
    : JSON.stringify([selection.serverId, selection.id]);
}

export function matchesAskScope(scope: string, selection: AskMeetingSelection) {
  if (typeof selection === "string") return scope !== ALL_MEETINGS;
  return (
    selection.serverId !== ALL_MEETINGS &&
    (scope === ALL_MEETINGS || selection.serverId === scope)
  );
}

export function askMeetingRef(
  scope: string,
  selection: AskMeetingSelection,
): MeetingRef {
  if (!matchesAskScope(scope, selection))
    throw new Error("Selected meeting is not available in this scope.");
  return typeof selection === "string"
    ? { serverId: scope, id: selection }
    : selection;
}

export type AskMessageRole = "user" | "chronote";
export type AskConversationVisibility = "private" | "server" | "public";
export type AskCitation = {
  serverId?: string;
  index: number;
  meetingId: string;
  eventId?: string;
};

export interface AskConversation {
  id: string;
  title: string;
  summary: string;
  createdAt: string;
  updatedAt: string;
  visibility?: AskConversationVisibility;
  sharedAt?: string;
  sharedByUserId?: string;
  sharedByTag?: string;
  archivedAt?: string;
  archivedByUserId?: string;
}

// A conversation id is unique only within its owner's server or account partition.
export interface AskHistoryEntry extends AskConversation {
  serverId: string;
}

export interface AskMessage {
  id: string;
  role: AskMessageRole;
  text: string;
  createdAt: string;
  sourceMeetingIds?: string[];
  sourceMeetings?: MeetingRef[];
  citations?: AskCitation[];
}

export interface AskSharedConversation {
  conversationId: string;
  title: string;
  summary: string;
  updatedAt: string;
  sharedAt?: string;
  ownerUserId: string;
  ownerTag?: string;
  archivedAt?: string;
}
