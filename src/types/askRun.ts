import type { AskCitation, AskRunStatus } from "./ask";
import type { MeetingRef } from "./meetingSearch";

export type { AskRunStatus } from "./ask";
export type AskRunScope = {
  userId: string;
  guildId: string;
  conversationId: string;
};
export type AskRunInput = AskRunScope & {
  requestId: string;
  question: string;
  contextMeetingIds?: string[];
  timezone?: string;
};
export type AskRunResult = {
  answer: string;
  citations?: AskCitation[];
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
