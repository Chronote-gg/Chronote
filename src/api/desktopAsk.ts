import {
  getAskApplicationRunByRequest,
  startAskApplicationRun,
  stopAskApplicationRun,
  type AskApplicationSnapshot,
} from "../services/askApplicationService";
import { submitAskFeedback } from "../services/askFeedbackService";
import { runIdentity } from "../services/askRunService";
import { getAskConversationRepository } from "../repositories/askConversationRepository";
import { TRPCError } from "@trpc/server";
import {
  ensureAskSharingAllowed,
  resolveAskSettings,
} from "../services/askSettings";
import { getAskRunRepository } from "../repositories/askRunRepository";
import { runRuntimeApiOperation } from "../services/runtimeApiOperationService";
import {
  askWithConversation,
  getAskConversationWithMessages,
  listAskConversations,
  getSharedConversationWithMessages,
  listSharedAskConversations,
  renameAskConversation,
  setAskConversationArchived,
  setAskConversationVisibility,
} from "../services/askConversationService";
import { assertMcpGuildMembership } from "../services/mcpMeetingAccess";
import { ensureManageGuildWithBotFresh } from "../services/guildAccessService";
import { resolveCaptureStatus } from "../utils/meetingCaptureNotice";
import { waitForAbortable } from "../utils/waitForAbortable";
import {
  isPersonalMeeting,
  PERSONAL_MEETING_GUILD_ID_PREFIX,
} from "../utils/meetingOwnership";
import type { AskConversation, AskMessage } from "../types/ask";
import type {
  ActionRequests,
  AskProgress,
  AskResponses,
  AskThread,
} from "../types/desktopActions";
import {
  type DesktopActor,
  accessibleMeeting,
  denied,
  unavailable,
  changed,
} from "./desktopAccess";

type Query = ActionRequests["ask"];
type Start = Extract<Query, { kind: "start" }>;

const privateChat = (item: AskConversation) =>
  !item.archivedAt && (!item.visibility || item.visibility === "private");
const metadata = ({
  id,
  title,
  updatedAt,
  visibility,
  archivedAt,
}: AskConversation): AskThread => ({
  id,
  title,
  updatedAt,
  visibility: visibility ?? "private",
  archived: Boolean(archivedAt),
});
const lines = (messages: AskMessage[]) =>
  messages.map(({ id, role, text, citations, createdAt }) => ({
    id,
    role,
    createdAt,
    text,
    citations,
  }));

async function settingsFor(userId: string, guildId: string) {
  if (guildId.startsWith(PERSONAL_MEETING_GUILD_ID_PREFIX)) return denied();
  await assertMcpGuildMembership(guildId, userId);
  const settings = await resolveAskSettings(guildId);
  if (
    !settings.askMembersEnabled &&
    !(await ensureManageGuildWithBotFresh(guildId, userId))
  )
    return denied();
  return settings;
}

async function ownChat(
  userId: string,
  guildId: string,
  conversationId: string,
) {
  const chat = await getAskConversationWithMessages(
    userId,
    guildId,
    conversationId,
  );
  return chat ?? unavailable();
}
function display({
  conversation,
  messages,
}: {
  conversation: AskConversation;
  messages: AskMessage[];
}) {
  return { conversation: metadata(conversation), messages: lines(messages) };
}

async function rateAnswer(
  userId: string,
  input: Extract<Query, { kind: "feedback" }>,
) {
  const { serverId, conversationId, messageId, rating, comment } = input;
  const { conversation, messages } = await ownChat(
    userId,
    serverId,
    conversationId,
  );
  if (
    conversation.archivedAt ||
    !messages.some((line) => line.id === messageId && line.role === "chronote")
  )
    return unavailable();
  await runRuntimeApiOperation("desktop.ask.feedback", (op) =>
    op.mutate(() =>
      submitAskFeedback({
        userId,
        guildId: serverId,
        conversationId,
        messageId,
        rating,
        comment,
        source: "desktop",
      }),
    ),
  );
  return { saved: true } satisfies AskResponses["feedback"];
}

type Edit =
  Extract<Query, { kind: "rename" | "archive" }> | ActionRequests["chats"];
async function reviewedChat(userId: string, input: Edit) {
  const { serverId: guildId, conversationId, updatedAt } = input;
  const { conversation } = await ownChat(userId, guildId, conversationId);
  if (conversation.updatedAt !== updatedAt) return changed();
  const active = await getAskRunRepository().getActive({
    userId,
    guildId,
    conversationId,
  });
  if (active && active.leaseExpiresAt > Date.now()) return changed();
  return conversation;
}
async function editChat(
  userId: string,
  input: Exclude<Edit, { kind: "shareChat" }>,
) {
  const reviewed = await reviewedChat(userId, input);
  if (reviewed.visibility && reviewed.visibility !== "private") return denied();
  const { serverId: guildId, conversationId } = input;
  const result = await runRuntimeApiOperation("desktop.ask.edit", (op) =>
    op.mutate(() =>
      input.kind === "archive"
        ? setAskConversationArchived({
            userId,
            guildId,
            conversationId,
            reviewed,
            archived: input.archived,
          })
        : renameAskConversation(
            userId,
            guildId,
            conversationId,
            input.title,
            reviewed,
          ),
    ),
  );
  return metadata(result ?? unavailable());
}

export async function desktopChatSharing(
  { userId, username }: DesktopActor,
  input: ActionRequests["chats"],
) {
  const { serverId: guildId, conversationId, visibility } = input;
  const { askSharingPolicy } = await settingsFor(userId, guildId);
  ensureAskSharingAllowed(askSharingPolicy, visibility);
  if (visibility === "public" && !input.acknowledgePublic)
    throw new TRPCError({ code: "BAD_REQUEST" });
  const reviewed = await reviewedChat(userId, input);
  if (reviewed.archivedAt && visibility !== "private") return denied();
  const updated = await runRuntimeApiOperation("desktop.ask.visibility", (op) =>
    op.mutate(() =>
      setAskConversationVisibility({
        userId,
        guildId,
        conversationId,
        visibility,
        sharedByTag: username ?? userId,
        reviewed,
      }),
    ),
  );
  return metadata(updated ?? unavailable());
}

type OtherChats = Extract<Query, { kind: "shared" | "readShared" }>;
async function sharedChats(userId: string, input: OtherChats) {
  const { serverId } = input;
  if (input.kind === "shared") {
    const rows = await listSharedAskConversations(serverId, userId);
    return rows.map(({ conversationId: id, title, updatedAt }) => ({
      id,
      title,
      updatedAt,
    }));
  }
  const chat = await getSharedConversationWithMessages(
    serverId,
    input.conversationId,
  );
  if (
    !chat ||
    chat.conversation.archivedAt ||
    chat.shared.ownerUserId === userId
  )
    return unavailable();
  return display(chat);
}

function progress(snapshot: AskApplicationSnapshot): AskProgress {
  const { status, text, activity, result } = snapshot;
  if (result && !privateChat(result.conversation)) return unavailable();
  return {
    status,
    text,
    activity,
    ...(result && {
      conversation: metadata(result.conversation),
      messages: lines(result.messages),
    }),
  };
}

async function checkSelection(userId: string, input: Start) {
  const { serverId, contextMeetingIds } = input;
  const signal = AbortSignal.timeout(10_000);
  for (const id of new Set(contextMeetingIds)) {
    const meeting = await waitForAbortable(signal, () =>
      accessibleMeeting(userId, { serverId, id }, signal),
    );
    if (
      isPersonalMeeting(meeting) ||
      resolveCaptureStatus(meeting) !== "complete"
    )
      return unavailable();
  }
}

async function start(
  userId: string,
  input: Start,
  agent: boolean,
): Promise<AskProgress> {
  const {
    serverId: guildId,
    conversationId,
    requestId,
    question,
    timezone,
    contextMeetingIds,
  } = input;
  if (input.continuation) {
    const chat = await ownChat(userId, guildId, conversationId);
    if (!privateChat(chat.conversation)) return unavailable();
  } else if (
    await getAskConversationRepository().getConversation(
      userId,
      guildId,
      conversationId,
    )
  )
    return changed();
  await checkSelection(userId, input);
  const request = {
    userId,
    guildId,
    conversationId,
    question,
    contextMeetingIds: [...new Set(contextMeetingIds)],
  };
  if (agent) {
    try {
      return progress(
        await startAskApplicationRun({ ...request, requestId, timezone }),
      );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "Conversation already has an active Ask run"
      )
        return changed();
      throw error;
    }
  }
  const result = await askWithConversation({
    ...request,
    viewerUserId: userId,
  });
  return {
    status: "completed",
    text: "",
    conversation: metadata(result.conversation),
    messages: lines(result.messages),
  };
}

async function trackReply(
  userId: string,
  input: Extract<Query, { kind: "status" | "stop" }>,
) {
  const { serverId: guildId, conversationId, requestId } = input;
  const address = { userId, guildId, conversationId, requestId };
  const snapshot =
    input.kind === "stop"
      ? await stopAskApplicationRun({
          ...address,
          runId: runIdentity(address),
        })
      : await getAskApplicationRunByRequest(address);
  if (!snapshot) return unavailable();
  const saved = await getAskConversationRepository().getConversation(
    userId,
    guildId,
    conversationId,
  );
  if (saved && !privateChat(saved)) return unavailable();
  return progress(snapshot);
}

export async function desktopAsk(
  { userId }: DesktopActor,
  input: Query,
): Promise<AskResponses[keyof AskResponses]> {
  const { serverId: guildId } = input;
  const settings = await settingsFor(userId, guildId);
  switch (input.kind) {
    case "settings": {
      const chat = input.conversationId
        ? await ownChat(userId, guildId, input.conversationId)
        : undefined;
      return {
        agent: settings.agentEnabled,
        policy: settings.askSharingPolicy,
        current: chat ? metadata(chat.conversation) : undefined,
      };
    }
    case "list": {
      const all = await listAskConversations(userId, guildId);
      return {
        threads: all.map(metadata),
        policy: settings.askSharingPolicy,
        agent: settings.agentEnabled,
      };
    }
    case "feedback":
      return rateAnswer(userId, input);
    case "thread":
      return display(await ownChat(userId, guildId, input.conversationId));
    case "shared":
    case "readShared":
      ensureAskSharingAllowed(settings.askSharingPolicy);
      return sharedChats(userId, input);
    case "archive":
    case "rename":
      return editChat(userId, input);
    case "start":
      return start(userId, input, settings.agentEnabled);
    case "stop":
    case "status":
      return trackReply(userId, input);
  }
}
