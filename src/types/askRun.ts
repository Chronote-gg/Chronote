import type { AskCitation, AskMeetingSelection } from "./ask";
import type { MeetingRef } from "./meetingSearch";

export type AskRunStatus =
  "queued" | "running" | "completed" | "stopped" | "interrupted" | "failed";
export type AskRunScope = {
  userId: string;
  guildId: string;
  conversationId: string;
};
export type AskRunInput = AskRunScope & {
  requestId: string;
  question: string;
  contextMeetingIds?: AskMeetingSelection[];
  timezone?: string;
};
export type AskRunResult = {
  answer: string;
  citations?: AskCitation[];
  sourceMeetings?: MeetingRef[];
  [key: string]: unknown;
};
export type AskRunSnapshot = {
  runId: string;
  requestId: string;
  conversationId: string;
  question: string;
  status: AskRunStatus;
  text: string;
  streamSources?: MeetingRef[];
  activity?: string;
  result?: AskRunResult;
  createdAt: string;
  updatedAt: string;
};
export type AskRunRecord = {
  input: AskRunInput;
  snapshot: AskRunSnapshot;
  ownerToken: string;
  version: number;
  leaseExpiresAt: number;
  privateState?: unknown;
};
export const isAskRunActive = (status: AskRunStatus) =>
  status === "queued" || status === "running";
