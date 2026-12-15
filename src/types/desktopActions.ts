import { z } from "zod";
import type { DesktopDelivery } from "./desktopMeetings";
import { personalTargets } from "./personalMeetingShares";
import type {
  AskMessage,
  AskRunStatus,
  AskConversationVisibility,
} from "./ask";

const key = z.string().min(1).max(256);
const meeting = { serverId: key, id: key };
const identifier = z.string().min(1).max(128);
const conversation = { serverId: key, conversationId: identifier };
const request = { ...conversation, requestId: identifier };
const reviewed = { ...conversation, updatedAt: identifier };
const visibility = z.enum(["private", "server", "public"]);
export const chatSharingAction = z.strictObject({
  kind: z.literal("shareChat"),
  ...reviewed,
  visibility,
  acknowledgePublic: z.boolean(),
});
const timeZone = z
  .string()
  .max(100)
  .refine((zone) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  });
export const askAction = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("settings"),
    serverId: key,
    conversationId: identifier.optional(),
  }),
  z.strictObject({ kind: z.literal("list"), serverId: key }),
  z.strictObject({ kind: z.literal("thread"), ...conversation }),
  z.strictObject({
    kind: z.literal("feedback"),
    ...conversation,
    messageId: identifier,
    rating: z.enum(["up", "down"]),
    comment: z.string().trim().max(1000).optional(),
  }),
  z.strictObject({ kind: z.literal("shared"), serverId: key }),
  z.strictObject({ kind: z.literal("readShared"), ...conversation }),
  z.strictObject({
    kind: z.literal("rename"),
    ...reviewed,
    title: z.string().trim().min(1).max(120),
  }),
  z.strictObject({
    kind: z.literal("archive"),
    ...reviewed,
    archived: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("start"),
    ...request,
    question: z.string().trim().min(1).max(10_000),
    timezone: timeZone.optional(),
    contextMeetingIds: z.array(key).max(3),
    continuation: z.boolean(),
  }),
  z.strictObject({ kind: z.literal("status"), ...request }),
  z.strictObject({ kind: z.literal("stop"), ...request }),
]);

const link = {
  ...meeting,
  expectedShareId: key.nullable(),
  accessVersion: z.number().int().nonnegative(),
};
export const sharingAction = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("read"), ...meeting }),
  z.strictObject({
    kind: z.literal("grants"),
    ...meeting,
    ...personalTargets,
    revision: key,
  }),
  z.strictObject({
    kind: z.literal("visibility"),
    ...link,
    visibility,
    acknowledgePublic: z.boolean(),
  }),
  z.strictObject({ kind: z.literal("rotate"), ...link }),
]);
export const correctionAction = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("suggest"),
    ...meeting,
    suggestion: z.string().trim().min(1).max(1500),
    notesVersion: z.number().int().positive(),
  }),
  z.strictObject({
    kind: z.literal("apply"),
    ...meeting,
    proposalId: identifier,
  }),
]);

export type AskListing = { id: string; title: string; updatedAt: string };
export type AskThread = AskListing & {
  visibility: AskConversationVisibility;
  archived: boolean;
};
export type AskLine = Pick<
  AskMessage,
  "id" | "role" | "createdAt" | "text" | "citations"
>;
export type AskLibrary = {
  threads: AskThread[];
  agent: boolean;
  policy: "off" | "server" | "public";
};
export type AskMessages = { conversation: AskThread; messages: AskLine[] };
export type AskProgress = {
  status: AskRunStatus;
  text: string;
  activity?: string;
  messages?: AskLine[];
  conversation?: AskThread;
};
export type PersonalRecipients = {
  kind: "personal";
  revision: string;
  userIds: string[];
  guildIds: string[];
};
export type ShareVisibility = z.infer<typeof visibility>;
export type ServerLink = {
  kind: "server";
  policy: "off" | "server" | "public";
  visibility: ShareVisibility;
  shareId: string | null;
  accessVersion: number;
};
export type SharingState = PersonalRecipients | ServerLink;
export type CorrectionPreview =
  | { changed: false }
  | {
      changed: true;
      proposalId: string;
      diff: string;
      proposed: string;
      expiresAtMs: number;
    };
export type CorrectionReceipt = {
  saved: true;
  delivery: DesktopDelivery;
};
export type ActionRequests = {
  ask: z.infer<typeof askAction>;
  chats: z.infer<typeof chatSharingAction>;
  sharing: z.infer<typeof sharingAction>;
  corrections: z.infer<typeof correctionAction>;
};
export type AskResponses = {
  settings: Pick<AskLibrary, "agent" | "policy"> & { current?: AskThread };
  list: AskLibrary;
  thread: AskMessages;
  feedback: { saved: true };
  shared: AskListing[];
  readShared: AskMessages;
  rename: AskThread;
  archive: AskThread;
  start: AskProgress;
  status: AskProgress;
  stop: AskProgress;
};
export type CorrectionResponses = {
  suggest: CorrectionPreview;
  apply: CorrectionReceipt;
};
export type ActionChannel = keyof ActionRequests;
