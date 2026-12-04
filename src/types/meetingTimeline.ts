import type { ChatAttachment } from "./chat";

export type MeetingEventType = "voice" | "chat" | "tts" | "presence" | "bot";

export type MeetingEvent = {
  id: string;
  type: MeetingEventType;
  time: string;
  speaker?: string;
  avatarUrl?: string;
  text: string;
  messageId?: string;
  attachments?: ChatAttachment[];
  attachmentOnly?: boolean;
  offsetSeconds?: number;
  speechRanges?: Array<{ start: number; end: number }>;
};
