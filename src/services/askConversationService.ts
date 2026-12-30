import { v4 as uuid } from "uuid";
import { ALL_MEETINGS, type AskMeetingSelection } from "../types/ask";
import { readAccountAskMeeting, resolveAskPrincipal } from "./askAccessService";
import { mapWithConcurrency } from "../utils/mapWithConcurrency";
import { answerQuestionService } from "./askService";
import { getAskConversationRepository } from "../repositories/askConversationRepository";
import type {
  AskConversation,
  AskConversationVisibility,
  AskHistoryEntry,
  AskMessage,
  AskSharedConversation,
} from "../types/ask";
import { nowIso } from "../utils/time";
import { config } from "./configService";
import { renderAskAnswer, stripCitationTags } from "./askCitations";
import { getMeetingHistoryService } from "./meetingHistoryService";
import {
  checkUserMeetingAccess,
  type MeetingAccessContext,
} from "./meetingAccessService";
import type { MeetingRef } from "../types/meetingSearch";
import { isRestrictedGuildMeeting } from "../utils/meetingVisibility";

const DEFAULT_TITLE = "New question";

const truncate = (text: string, maxLen: number) =>
  text.length > maxLen ? `${text.slice(0, maxLen)}...` : text;

const summarize = (text: string) =>
  truncate(text.replace(/\s+/g, " ").trim(), 160);

const resolvePortalBaseUrl = () =>
  config.frontend.siteUrl.trim().replace(/\/$/, "");

const renderMessageForDisplay = (options: {
  message: AskMessage;
  guildId: string;
  portalBaseUrl: string;
}): AskMessage => {
  if (options.message.role !== "chronote") {
    return { ...options.message };
  }
  const rendered = renderAskAnswer({
    text: options.message.text,
    citations: options.message.citations ?? [],
    guildId: options.guildId,
    portalBaseUrl: options.portalBaseUrl,
  });
  return {
    ...options.message,
    text: rendered,
  };
};

const buildConversation = (
  userId: string,
  guildId: string,
  conversationId?: string,
): AskConversation => {
  const now = nowIso();
  return {
    id: conversationId ?? uuid(),
    title: DEFAULT_TITLE,
    summary: "",
    createdAt: now,
    updatedAt: now,
    visibility: "private",
  };
};

const buildShareRecord = (options: {
  guildId: string;
  ownerUserId: string;
  ownerTag?: string;
  conversation: AskConversation;
  sharedAt: string;
  sharedByUserId: string;
  sharedByTag?: string;
}) => {
  const {
    guildId,
    ownerUserId,
    ownerTag,
    conversation,
    sharedAt,
    sharedByUserId,
    sharedByTag,
  } = options;
  return {
    pk: `GUILD#${guildId}`,
    sk: `SHARE#${conversation.id}`,
    type: "share" as const,
    conversationId: conversation.id,
    guildId,
    ownerUserId,
    ownerTag,
    title: conversation.title,
    summary: conversation.summary,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    sharedAt,
    sharedByUserId,
    sharedByTag,
    archivedAt: conversation.archivedAt,
    archivedByUserId: conversation.archivedByUserId,
  };
};

const isSharedVisibility = (visibility?: AskConversationVisibility) =>
  visibility === "server" || visibility === "public";

type SavedAskSourceReads = {
  sources: Map<string, Promise<boolean>>;
  context: MeetingAccessContext;
};
const sourceReads = (): SavedAskSourceReads => ({
  sources: new Map(),
  context: new Map(),
});

async function readableSource(
  ref: MeetingRef,
  viewerUserId: string,
  context: MeetingAccessContext,
  shared: boolean,
) {
  const meeting = await getMeetingHistoryService(ref.serverId, ref.id);
  if (
    !meeting ||
    meeting.guildId !== ref.serverId ||
    meeting.channelId_timestamp !== ref.id
  )
    return false;
  if (shared && isRestrictedGuildMeeting(meeting)) return false;
  const decision = await checkUserMeetingAccess({
    purpose: "browse",
    userId: viewerUserId,
    guildId: ref.serverId,
    meeting,
    accessContext: context,
  });
  return decision.allowed === true;
}

async function canReadSavedAskSourceRefs(
  sources: MeetingRef[],
  viewerUserId: string | undefined,
  reads: SavedAskSourceReads,
  mode: "account" | "private" | "shared",
) {
  if (!viewerUserId) return sources.length === 0;
  for (const ref of sources) {
    const key = JSON.stringify([ref.serverId, ref.id, viewerUserId, mode]);
    let pending = reads.sources.get(key);
    if (!pending) {
      pending =
        mode === "account"
          ? readAccountAskMeeting(viewerUserId, ref, reads.context).then(
              Boolean,
            )
          : readableSource(ref, viewerUserId, reads.context, mode === "shared");
      reads.sources.set(key, pending);
    }
    if (!(await pending)) return false;
  }
  return true;
}

async function filterConversationList<T>(
  list: T[],
  canRead: (entry: T) => Promise<boolean>,
): Promise<T[]> {
  const decisions = await mapWithConcurrency(list, 8, canRead);
  return list.filter((_, index) => decisions[index]);
}

type SavedSources = Pick<
  AskMessage,
  "sourceMeetingIds" | "sourceMeetings" | "citations"
>;

function resolveSavedRefs(guildId: string, message: SavedSources) {
  const refs = [...(message.sourceMeetings ?? [])];
  for (const citation of message.citations ?? []) {
    if (guildId === ALL_MEETINGS && !citation.serverId) return null;
    refs.push({
      serverId: citation.serverId ?? guildId,
      id: citation.meetingId,
    });
  }
  // Bare IDs belong to old server conversations. Never guess an account source.
  const qualified = new Set(refs.map((ref) => ref.id));
  for (const id of message.sourceMeetingIds ?? []) {
    if (qualified.has(id)) continue;
    if (guildId === ALL_MEETINGS) return null;
    refs.push({ serverId: guildId, id });
  }
  return refs;
}

export async function canReadSavedAskSources(
  guildId: string,
  messages: SavedSources[],
  viewerUserId?: string,
  reads = sourceReads(),
  shared = false,
) {
  if (guildId === ALL_MEETINGS && shared) return false;
  const mode =
    guildId === ALL_MEETINGS ? "account" : shared ? "shared" : "private";
  const sources: MeetingRef[] = [];
  for (const message of messages) {
    const refs = resolveSavedRefs(guildId, message);
    if (!refs) return false;
    sources.push(...refs);
  }
  return canReadSavedAskSourceRefs(sources, viewerUserId, reads, mode);
}

export async function listAskConversations(
  userId: string,
  guildId: string,
): Promise<AskHistoryEntry[]> {
  const repo = getAskConversationRepository();
  const { serverIds } = await resolveAskPrincipal(userId, guildId);
  const scopes =
    guildId === ALL_MEETINGS ? [ALL_MEETINGS, ...serverIds] : serverIds;
  const lists = await mapWithConcurrency(scopes, 4, async (serverId) => {
    const conversations = await repo.listConversations(userId, serverId);
    return conversations.map((conversation) => ({ ...conversation, serverId }));
  });
  const reads = sourceReads();
  const readable = await filterConversationList(
    lists.flat(),
    async ({ serverId, id }) => {
      const messages = await repo.listMessageSources(userId, serverId, id);
      return canReadSavedAskSources(serverId, messages, userId, reads);
    },
  );
  return readable.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function listSharedAskConversations(
  guildId: string,
  viewerUserId: string,
) {
  const repo = getAskConversationRepository();
  const conversations = (await repo.listSharedConversations(guildId)).filter(
    (conversation) =>
      conversation.ownerUserId !== viewerUserId && !conversation.archivedAt,
  );
  const reads = sourceReads();
  const shareable = await filterConversationList(
    conversations,
    async (shared) => {
      const conversation = await getShareableConversation(guildId, shared);
      if (!conversation) return false;
      const messages = await repo.listMessageSources(
        shared.ownerUserId,
        guildId,
        shared.conversationId,
      );
      return canReadSavedAskSources(
        guildId,
        messages,
        conversation.visibility === "server" ? viewerUserId : undefined,
        reads,
        true,
      );
    },
  );
  return shareable.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getAskConversationWithMessages(
  userId: string,
  guildId: string,
  conversationId: string,
) {
  const repo = getAskConversationRepository();
  const conversation = await repo.getConversation(
    userId,
    guildId,
    conversationId,
  );
  if (!conversation) {
    return undefined;
  }
  const messages = await repo.listMessages(userId, guildId, conversationId);
  if (!(await canReadSavedAskSources(guildId, messages, userId)))
    return undefined;
  const portalBaseUrl = resolvePortalBaseUrl();
  return {
    conversation,
    messages: messages.map((message) =>
      renderMessageForDisplay({ message, guildId, portalBaseUrl }),
    ),
  };
}

async function getShareableConversation(
  guildId: string,
  shared: AskSharedConversation,
) {
  const repo = getAskConversationRepository();
  const { ownerUserId, conversationId } = shared;
  const conversation = await repo.getConversation(
    ownerUserId,
    guildId,
    conversationId,
  );
  if (!conversation || !isSharedVisibility(conversation.visibility)) return;
  return conversation;
}

export async function getSharedConversationWithMessages(
  guildId: string,
  conversationId: string,
  viewerUserId?: string,
) {
  const repo = getAskConversationRepository();
  const shared = await repo.getSharedConversation(guildId, conversationId);
  if (!shared) return;
  const conversation = await getShareableConversation(guildId, shared);
  if (!conversation) return;
  const messages = await repo.listMessages(
    shared.ownerUserId,
    guildId,
    conversationId,
  );
  if (
    !(await canReadSavedAskSources(
      guildId,
      messages,
      conversation.visibility === "server" ? viewerUserId : undefined,
      sourceReads(),
      true,
    ))
  )
    return;
  const portalBaseUrl = resolvePortalBaseUrl();
  return {
    conversation,
    messages: messages.map((message) =>
      renderMessageForDisplay({ message, guildId, portalBaseUrl }),
    ),
    shared,
  };
}

async function visibleConversationMetadata(
  userId: string,
  guildId: string,
  conversation: AskConversation,
) {
  const messages = await getAskConversationRepository().listMessageSources(
    userId,
    guildId,
    conversation.id,
  );
  return (await canReadSavedAskSources(guildId, messages, userId))
    ? conversation
    : { ...conversation, title: DEFAULT_TITLE, summary: "" };
}

async function writeConversationAndCurrentShare(
  userId: string,
  guildId: string,
  updated: AskConversation,
) {
  const repo = getAskConversationRepository();
  await repo.writeConversation(userId, guildId, updated);
  if (isSharedVisibility(updated.visibility) && updated.sharedAt) {
    await repo.writeSharedConversation(
      buildShareRecord({
        guildId,
        ownerUserId: userId,
        ownerTag: updated.sharedByTag,
        conversation: updated,
        sharedAt: updated.sharedAt,
        sharedByUserId: updated.sharedByUserId ?? userId,
        sharedByTag: updated.sharedByTag,
      }),
    );
  }
}

export async function renameAskConversation(
  userId: string,
  guildId: string,
  conversationId: string,
  title: string,
) {
  const repo = getAskConversationRepository();
  const existing = await repo.getConversation(userId, guildId, conversationId);
  if (!existing) {
    return undefined;
  }
  const updated: AskConversation = {
    ...existing,
    title,
    updatedAt: nowIso(),
  };
  await writeConversationAndCurrentShare(userId, guildId, updated);
  return visibleConversationMetadata(userId, guildId, updated);
}

export async function setAskConversationVisibility(params: {
  userId: string;
  guildId: string;
  conversationId: string;
  visibility: AskConversationVisibility;
  sharedByTag?: string;
}) {
  const repo = getAskConversationRepository();
  const { userId, guildId, conversationId, visibility, sharedByTag } = params;
  if (guildId === ALL_MEETINGS && visibility !== "private") return undefined;
  const existing = await repo.getConversation(userId, guildId, conversationId);
  if (!existing) {
    return undefined;
  }
  const now = nowIso();
  const isShared = isSharedVisibility(visibility);
  if (
    isShared &&
    !(await canReadSavedAskSources(
      guildId,
      await repo.listMessageSources(userId, guildId, conversationId),
      visibility === "server" ? userId : undefined,
      sourceReads(),
      true,
    ))
  )
    return undefined;
  const updated: AskConversation = {
    ...existing,
    visibility,
    sharedAt: isShared ? now : undefined,
    sharedByUserId: isShared ? userId : undefined,
    sharedByTag: isShared ? sharedByTag : undefined,
    updatedAt: now,
  };
  await repo.writeConversation(userId, guildId, updated);
  if (isShared) {
    await repo.writeSharedConversation(
      buildShareRecord({
        guildId,
        ownerUserId: userId,
        ownerTag: sharedByTag,
        conversation: updated,
        sharedAt: updated.sharedAt ?? now,
        sharedByUserId: userId,
        sharedByTag,
      }),
    );
  } else {
    await repo.deleteSharedConversation(guildId, conversationId);
  }
  return visibleConversationMetadata(userId, guildId, updated);
}

export async function setAskConversationArchived(params: {
  userId: string;
  guildId: string;
  conversationId: string;
  archived: boolean;
}) {
  const repo = getAskConversationRepository();
  const { userId, guildId, conversationId, archived } = params;
  const existing = await repo.getConversation(userId, guildId, conversationId);
  if (!existing) {
    return undefined;
  }
  const now = nowIso();
  const updated: AskConversation = {
    ...existing,
    archivedAt: archived ? now : undefined,
    archivedByUserId: archived ? userId : undefined,
    updatedAt: now,
  };
  await writeConversationAndCurrentShare(userId, guildId, updated);
  return visibleConversationMetadata(userId, guildId, updated);
}

async function conversationHistory(
  userId: string,
  guildId: string,
  viewerUserId: string,
  existing?: AskConversation,
) {
  if (!existing) return [];
  const messages = await getAskConversationRepository().listMessages(
    userId,
    guildId,
    existing.id,
  );
  if (!(await canReadSavedAskSources(guildId, messages, viewerUserId)))
    throw new Error("Meeting access changed. Start a new conversation.");
  return messages;
}

export async function askWithConversation(params: {
  userId: string;
  guildId: string;
  question: string;
  conversationId?: string;
  channelId?: string;
  tags?: string[];
  scope?: "guild" | "channel";
  viewerUserId?: string;
  contextMeetingIds?: AskMeetingSelection[];
}) {
  const repo = getAskConversationRepository();
  const {
    userId,
    guildId,
    question,
    conversationId,
    channelId,
    tags,
    scope,
    viewerUserId = userId,
  } = params;
  const existing = conversationId
    ? await repo.getConversation(userId, guildId, conversationId)
    : undefined;
  const conversation =
    existing ?? buildConversation(userId, guildId, conversationId);
  const priorMessages = await conversationHistory(
    userId,
    guildId,
    viewerUserId,
    existing,
  );
  if (!existing) {
    await repo.writeConversation(userId, guildId, conversation);
  }

  const userMessage: AskMessage = {
    id: uuid(),
    role: "user",
    text: question,
    createdAt: nowIso(),
  };
  await repo.writeMessage(userId, guildId, conversation.id, userMessage);

  const history = priorMessages.slice(-10).map((message) => ({
    role: message.role,
    text: message.text,
  }));

  const {
    answer: rawAnswer,
    sourceMeetingIds,
    sourceMeetings,
    citations,
  } = await answerQuestionService({
    guildId,
    channelId: channelId ?? "",
    question,
    tags,
    scope,
    history,
    viewerUserId,
    contextMeetingIds: params.contextMeetingIds,
  });
  const resolvedCitations = citations ?? [];
  const portalBaseUrl = resolvePortalBaseUrl();
  const renderedAnswer = renderAskAnswer({
    text: rawAnswer,
    citations: resolvedCitations,
    guildId,
    portalBaseUrl,
  });

  const replyMessage: AskMessage = {
    id: uuid(),
    role: "chronote",
    text: rawAnswer,
    createdAt: nowIso(),
    sourceMeetingIds,
    sourceMeetings,
    citations: resolvedCitations,
  };
  await repo.writeMessage(userId, guildId, conversation.id, replyMessage);

  const shouldUpdateTitle =
    conversation.title === DEFAULT_TITLE ||
    conversation.title.trim().length === 0;
  const updatedConversation: AskConversation = {
    ...conversation,
    title: shouldUpdateTitle ? truncate(question, 80) : conversation.title,
    summary: summarize(stripCitationTags(rawAnswer)) || conversation.summary,
    updatedAt: nowIso(),
  };
  await repo.writeConversation(userId, guildId, updatedConversation);
  if (isSharedVisibility(updatedConversation.visibility)) {
    const sharedAt = updatedConversation.sharedAt ?? nowIso();
    await repo.writeSharedConversation(
      buildShareRecord({
        guildId,
        ownerUserId: userId,
        ownerTag: updatedConversation.sharedByTag,
        conversation: updatedConversation,
        sharedAt,
        sharedByUserId: updatedConversation.sharedByUserId ?? userId,
        sharedByTag: updatedConversation.sharedByTag,
      }),
    );
  }

  const visibleConversation = await visibleConversationMetadata(
    userId,
    guildId,
    updatedConversation,
  );
  if (
    !visibleConversation ||
    !(await canReadSavedAskSources(guildId, [replyMessage], viewerUserId))
  )
    throw new Error("Meeting access changed. Ask again with current access.");

  return {
    conversationId: conversation.id,
    answer: renderedAnswer,
    sourceMeetingIds,
    conversation: visibleConversation,
    messages: [
      renderMessageForDisplay({
        message: userMessage,
        guildId,
        portalBaseUrl,
      }),
      renderMessageForDisplay({
        message: replyMessage,
        guildId,
        portalBaseUrl,
      }),
    ],
  };
}

/** Project an authoritative completed run. Retrying this does not run the agent. */
export async function persistCompletedAskRun(params: {
  userId: string;
  guildId: string;
  conversationId: string;
  requestId: string;
  question: string;
  createdAt: string;
  completedAt: string;
  result: {
    answer: string;
    citations?: import("../types/ask").AskCitation[];
    sourceMeetingIds?: string[];
    sourceMeetings?: MeetingRef[];
  };
}) {
  const { userId, guildId, conversationId, requestId, result } = params;
  const citations = result.citations ?? [];
  const sourceMeetingIds = result.sourceMeetingIds ?? [];
  const repo = getAskConversationRepository();
  const existing = await repo.getConversation(userId, guildId, conversationId);
  const conversation: AskConversation = {
    ...(existing ?? buildConversation(userId, guildId, conversationId)),
    createdAt: existing?.createdAt ?? params.createdAt,
    updatedAt: params.completedAt,
    title:
      !existing || existing.title === DEFAULT_TITLE
        ? truncate(params.question, 80)
        : existing.title,
    summary: summarize(stripCitationTags(result.answer)),
  };
  const messages: AskMessage[] = [
    {
      id: `${requestId}:user`,
      role: "user",
      text: params.question,
      createdAt: params.createdAt,
    },
    {
      id: `${requestId}:answer`,
      role: "chronote",
      text: result.answer,
      createdAt: params.completedAt,
      citations,
      sourceMeetingIds,
      sourceMeetings: result.sourceMeetings,
    },
  ];
  for (const message of messages)
    await repo.writeMessage(userId, guildId, conversationId, message);
  await repo.writeCompletedConversation(userId, guildId, conversation);
  const current =
    (await repo.getConversation(userId, guildId, conversationId)) ??
    conversation;
  if (
    isSharedVisibility(current.visibility) &&
    current.updatedAt === params.completedAt
  ) {
    await repo.writeCompletedShare(
      buildShareRecord({
        guildId,
        ownerUserId: userId,
        ownerTag: current.sharedByTag,
        conversation: current,
        sharedAt: current.sharedAt ?? params.completedAt,
        sharedByUserId: current.sharedByUserId ?? userId,
        sharedByTag: current.sharedByTag,
      }),
    );
  }
  return {
    conversationId,
    conversation: await visibleConversationMetadata(userId, guildId, current),
    answer: renderAskAnswer({
      text: result.answer,
      citations,
      guildId,
      portalBaseUrl: resolvePortalBaseUrl(),
    }),
    sourceMeetingIds,
    messages: messages.map((message) =>
      renderMessageForDisplay({
        message,
        guildId,
        portalBaseUrl: resolvePortalBaseUrl(),
      }),
    ),
  };
}
