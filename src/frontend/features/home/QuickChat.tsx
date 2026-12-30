import { Link } from "@tanstack/react-router";
import { IconArrowDown, IconExternalLink, IconPlus } from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AskMessage } from "../../../types/ask";
import { PortalLoading } from "../../components/PortalLoading";
import { useAuthNavigationBlocker } from "../../hooks/useAuthNavigationBlocker";
import { trpc } from "../../services/trpc";
import { askLocation } from "../../utils/askLinks";
import { useHomeChat } from "../ask/AskDraft";
import { AskMessageBubble } from "../ask/AskMessageBubble";
import { useAskLinks } from "../ask/AskMessageList";
import { AskScopePicker } from "../ask/AskScopePicker";
import { buildConversationMessagesUpdate } from "../ask/askConversationUtils";
import { QuestionComposer } from "../ask/QuestionComposer";
import { refreshAccess } from "../ask/useAskConversationQueries";
import { useAskReferences } from "../ask/useAskReferences";
import { useAskRequest } from "../ask/useAskRequest";
import { useChatScroll } from "../ask/useChatScroll";
import styles from "./QuickChat.module.css";

type Reply = Awaited<
  ReturnType<ReturnType<typeof useAskRequest>["mutateAsync"]>
>;
const roleLabels = { user: "You", chronote: "Chronote" };

function pendingMessages(
  question: string,
  text: string,
  activity?: string,
): AskMessage[] {
  const messages: AskMessage[] = [];
  if (question)
    messages.push({
      id: "optimistic-user",
      role: "user",
      text: question,
      createdAt: "",
    });
  messages.push({
    role: "chronote",
    id: text ? "active-run" : "thinking",
    text: text || activity || "Checking meetings",
    createdAt: "",
  });
  return messages;
}

function useQuickChatPanel(active: boolean) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = panel.current;
    if (!node || !active) return;
    node.scrollIntoView({ block: "nearest" });
    let height = node.offsetHeight;
    const resize = new ResizeObserver(() => {
      const { top, bottom } = node.getBoundingClientRect();
      // Keep the reply field in reach while streaming unless the reader scrolled away.
      if (top + height <= window.innerHeight + 1 && bottom > window.innerHeight)
        node.scrollIntoView({ block: "nearest" });
      height = node.offsetHeight;
    });
    resize.observe(node);
    return () => resize.disconnect();
  }, [active]);
  return panel;
}

function useQuickConversation(recoveredId: string | null) {
  const { scope: serverId, conversationId, setConversationId } = useHomeChat();
  const [accepted, setAccepted] = useState(false);
  const id = conversationId ?? recoveredId;
  useEffect(() => {
    if (recoveredId && !conversationId) setConversationId(recoveredId);
  }, [conversationId, recoveredId, setConversationId]);
  const utils = trpc.useUtils();
  const query = trpc.ask.getConversation.useQuery(
    { serverId, conversationId: id ?? "" },
    { ...refreshAccess, enabled: Boolean(id) },
  );
  // An ID survives access checks. Only a fresh read or a reply received here can show its messages.
  const loading = Boolean(
    id && !accepted && !query.isFetchedAfterMount && !query.error,
  );
  const data = loading || query.error ? undefined : query.data;
  const archived = Boolean(data?.conversation.archivedAt);
  const accept = useCallback(
    (result: Reply) => {
      utils.ask.getConversation.setData(
        { serverId, conversationId: result.conversationId },
        buildConversationMessagesUpdate(result.conversation, result.messages),
      );
      setAccepted(true);
      setConversationId(result.conversationId);
    },
    [serverId, setConversationId, utils],
  );
  return {
    id,
    archived,
    accept,
    clear: () => {
      setAccepted(false);
      setConversationId(null);
    },
    query: {
      data,
      error: query.error,
      refetch: query.refetch,
      isLoading: loading,
    },
    // Merge the recovered reply after the first history read, only once.
    canRestore: !accepted && !loading && !query.error && !archived,
  };
}

function QuickTranscript({
  serverId,
  query,
  isPending,
  question,
  text,
  activity,
}: {
  serverId: string;
  query: ReturnType<typeof useQuickConversation>["query"];
  isPending: boolean;
  question: string;
  text: string;
  activity?: string;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const linkHandler = useAskLinks(serverId);
  const messages = query.data?.messages ?? [];
  const displayMessages = isPending
    ? [...messages, ...pendingMessages(question, text, activity)]
    : messages;
  const scroll = useChatScroll(
    viewport,
    serverId,
    messages.length,
    text.length,
    isPending,
  );
  return (
    <div className={styles.body}>
      <div
        ref={viewport}
        className={styles.messages + " ph-no-capture"}
        data-testid="quick-messages"
        role="log"
        aria-label="Quick chat"
        aria-busy={isPending}
        tabIndex={0}
      >
        {query.isLoading ? (
          <PortalLoading region="conversation" />
        ) : query.error ? (
          <div role="alert">
            Couldn’t load this chat.{" "}
            <button onClick={() => void query.refetch()}>Try again</button>
          </div>
        ) : (
          displayMessages.map((message) => (
            <AskMessageBubble
              key={message.id}
              message={message}
              roleLabels={roleLabels}
              compact
              highlighted={false}
              linkHandler={linkHandler}
            />
          ))
        )}
      </div>
      {scroll.away && (
        <button
          onClick={scroll.jump}
          className={styles.jump}
          aria-label="Jump to latest message"
        >
          <IconArrowDown size={17} />
        </button>
      )}
    </div>
  );
}

export function QuickChat({ agentEnabled }: { agentEnabled: boolean }) {
  const {
    scope: serverId,
    setScope,
    draft: [draft, setDraft],
  } = useHomeChat();
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const mounted = useRef(false);
  const {
    mutateAsync,
    isPending,
    paneProps,
    question,
    text,
    recoveredConversationId,
    recoveredResult,
    reset,
  } = useAskRequest({
    agentEnabled,
    serverId,
    surface: "home",
    conversationId: null,
    errorMessage: error,
    setErrorMessage: setError,
    setDraft,
  });
  const { id, accept, clear, query, canRestore, archived } =
    useQuickConversation(recoveredConversationId);
  const referenceProps = useAskReferences(serverId);
  const active = Boolean(id || isPending);
  const panel = useQuickChatPanel(active);
  useAuthNavigationBlocker(isPending);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!recoveredResult || !canRestore) return;
    accept(recoveredResult);
    setDraft((current) => (current === question ? "" : current));
  }, [recoveredResult, canRestore, accept, question, setDraft]);
  const conversation = query.data?.conversation;

  async function submit(value: string) {
    setError(null);
    setDraft(value);
    try {
      const result = await mutateAsync({
        serverId,
        question: value,
        conversationId: id ?? undefined,
      });
      if (!mounted.current) return;
      accept(result);
      setDraft("");
    } catch (err) {
      if (mounted.current)
        setError(
          err instanceof Error ? err.message : "Could not send your question.",
        );
    }
  }

  function startNew() {
    reset();
    clear();
    setError(null);
    setDraft("");
    input.current?.focus({ preventScroll: true });
  }

  const scope = (
    <AskScopePicker value={serverId} onChange={setScope} disabled={isPending} />
  );
  return (
    <div ref={panel} className={active ? styles.active : undefined}>
      {active && (
        <>
          <div className={styles.header}>
            {scope}
            <button
              type="button"
              disabled={isPending}
              onClick={startNew}
              aria-label="New chat"
              title="New chat"
            >
              <IconPlus size={18} />
            </button>
            {conversation && !isPending && (
              <Link
                {...askLocation(serverId)}
                search={{ list: "mine", conversationId: conversation.id }}
                aria-label="Open full conversation"
                title="Open full conversation"
              >
                <IconExternalLink size={18} />
              </Link>
            )}
          </div>
          <QuickTranscript
            serverId={serverId}
            query={query}
            isPending={isPending}
            question={question || draft}
            text={text}
            activity={paneProps.activity}
          />
        </>
      )}
      <QuestionComposer
        mode={active ? "reply" : "home"}
        scope={active ? undefined : scope}
        value={isPending ? "" : draft}
        inputRef={input}
        onChange={setDraft}
        onSend={submit}
        {...referenceProps}
        pending={isPending}
        onStop={paneProps.onStop}
        sendDisabled={query.isLoading}
        disabled={Boolean(query.error) || archived}
        placeholder={
          archived
            ? "Archived chats are read only."
            : active
              ? "Ask a follow-up…"
              : "Ask about a meeting, #channel or @person…"
        }
      />
      {paneProps.errorMessage && (
        <div className={styles.error} role="alert">
          {paneProps.errorMessage}
        </div>
      )}
    </div>
  );
}
