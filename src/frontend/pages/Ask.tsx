import { useAskReferences } from "../features/ask/useAskReferences";
import { useAskDraft } from "../features/ask/AskDraft";
import { AskScopePicker } from "../features/ask/AskScopePicker";
import { ALL_MEETINGS } from "../../types/ask";
import { useAuthNavigationBlocker } from "../hooks/useAuthNavigationBlocker";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Group, Modal, Stack, Textarea } from "@mantine/core";
import {
  contextKey,
  contextSelection,
  type AskContextMeeting,
} from "../features/ask/AskStartingState";
import {
  AskModeNotice,
  AskStartingContext,
  AskContextAction,
  AskContextChips,
  AskContextModal,
} from "../features/ask/AskContextControls";
import { useDebouncedValue } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { AskPageLayout } from "../features/ask/AskPageLayout";
import { buildConversationMessagesUpdate } from "../features/ask/askConversationUtils";
import { useAskRequest } from "../features/ask/useAskRequest";
import {
  useAskConversationQueries,
  useAskHistory,
} from "../features/ask/useAskConversationQueries";
import {
  canShowAskStarting,
  useAskMeetingPicker,
} from "../features/ask/useAskMeetingPicker";
import { useAskActions } from "../features/ask/useAskActions";
import { useAskPageEffects } from "../features/ask/useAskPageEffects";
import { trpc } from "../services/trpc";
import { useGuildContext } from "../contexts/GuildContext";
import type { AskConversation, AskMessage } from "../../types/ask";
import {
  askLocation,
  buildDisplayMessages,
  resolveListMode,
  type ListMode,
} from "../utils/askLinks";
import {
  resolveAskFocusReady,
  filterConversationsByQuery,
  historyRows,
  resolveAllowOptimistic,
  resolveCanExport,
  resolveConversationData,
  resolveDisplayTitle,
  resolveListIds,
  resolveNextConversationId,
  resolveShareActionDisabled,
  resolveShareBadgeLabel,
  resolveShareDisplayVisibility,
  resolveShareUrls,
} from "../features/ask/askPageState";

function conversationReady(state: {
  conversationBusy: boolean;
  conversationError: unknown;
}) {
  return !state.conversationBusy && !state.conversationError;
}

function canSelectFromHistory(
  history: ReturnType<typeof useAskHistory>,
  state: ReturnType<typeof useAskConversationQueries>["listState"],
  activeId: string | null,
  draft: string,
  pending: boolean,
) {
  if (
    history.allHistory ||
    state.listError ||
    state.conversationError ||
    pending
  )
    return false;
  // A delayed history response must not redirect a draft into an older thread.
  return Boolean(activeId || !draft.trim());
}

export default function Ask() {
  const { serverId = ALL_MEETINGS } = useParams({ strict: false });
  const location = useAskLocation(serverId);
  const history = useAskHistory(serverId, location.chatScope);
  return (
    <AskWorkspace
      key={location.chatScope}
      history={history}
      location={location}
    />
  );
}

function AskWorkspace({
  history,
  location,
}: {
  history: ReturnType<typeof useAskHistory>;
  location: ReturnType<typeof useAskLocation>;
}) {
  const { query, setQuery, allHistory, labels } = history;
  const { guilds } = useGuildContext();
  const trpcUtils = trpc.useUtils();
  const navigate = useNavigate();
  const {
    listMode,
    highlightedMessageId,
    searchConversationId,
    newChat,
    chatScope: selectedGuildId,
  } = location;
  const [meetingQuery, setMeetingQuery] = useState("");
  const [debouncedMeetingQuery] = useDebouncedValue(meetingQuery, 300);
  const [meetingCursor, setMeetingCursor] = useState<string | undefined>();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [draft, setDraft] = useAskDraft(selectedGuildId, searchConversationId);
  const [contextMeetings, setContextMeetings] = useState<AskContextMeeting[]>(
    [],
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(newChat);
  useEffect(() => {
    setContextMeetings([]);
    setMeetingQuery("");
    setMeetingCursor(undefined);
    setPickerOpen(false);
    if (searchConversationId || newChat) setIsCreatingNew(newChat);
  }, [selectedGuildId, searchConversationId, listMode, newChat]);
  const [newConversationRequested, setNewConversationRequested] =
    useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiveModalOpen, setArchiveModalOpen] = useState(false);
  const [archiveNextState, setArchiveNextState] = useState<boolean | null>(
    null,
  );
  const [feedbackModalOpen, setFeedbackModalOpen] = useState(false);
  const [feedbackDraft, setFeedbackDraft] = useState("");
  useAuthNavigationBlocker(Boolean(draft));
  useAuthNavigationBlocker(Boolean(renameDraft), renaming);
  useAuthNavigationBlocker(Boolean(feedbackDraft), feedbackModalOpen);
  const [pendingFeedback, setPendingFeedback] = useState<{
    conversationId: string;
    messageId: string;
  } | null>(null);
  const [feedbackByMessage, setFeedbackByMessage] = useState<
    Record<string, "up" | "down">
  >({});
  const [optimisticMessages, setOptimisticMessages] = useState<AskMessage[]>(
    [],
  );
  const [optimisticConversation, setOptimisticConversation] =
    useState<AskConversation | null>(null);
  const chatViewportRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const activeId = isCreatingNew ? null : searchConversationId;
  const {
    referenceServerId,
    retryHistory,
    threadState,
    settingsQuery,
    agentEnabled,
    searchEnabled,
    sharingEnabled,
    publicSharingEnabled: maySharePublicly,
    askAccessAllowed,
    mineConversations,
    sharedConversations,
    listState,
    conversationData,
    sharedConversationData,
  } = useAskConversationQueries({
    selectedGuildId,
    history,
    guilds,
    listMode,
    activeId,
  });
  const referenceProps = useAskReferences(referenceServerId);
  const askMutation = useAskRequest({
    agentEnabled,
    replyServer: history.replyServer,
    serverId: selectedGuildId,
    conversationId: activeId,
    setDraft,
    errorMessage,
    setErrorMessage,
  });
  const renameMutation = trpc.ask.rename.useMutation();
  const shareMutation = trpc.ask.setVisibility.useMutation();
  const archiveMutation = trpc.ask.setArchived.useMutation();
  const feedbackMutation = trpc.feedback.submitAsk.useMutation();

  const activeConversations = useMemo(
    () => mineConversations.filter((conv) => !conv.archivedAt),
    [mineConversations],
  );
  const archivedConversations = useMemo(
    () => mineConversations.filter((conv) => conv.archivedAt),
    [mineConversations],
  );
  const { conversationBusy, conversationError } = listState;
  // A new account chat has no automatic selection to wait for.
  const { listBusy, listError } = allHistory
    ? { listBusy: false, listError: null }
    : listState;
  const { activeConversation, activeMessages, sharedMeta } =
    resolveConversationData({
      listMode,
      isCreatingNew,
      activeId,
      conversationData,
      sharedConversationData,
    });

  const navigateToConversation = useCallback(
    (
      conversationId: string | null,
      mode: ListMode,
      serverId = selectedGuildId,
    ) => {
      navigate({
        ...askLocation(history.serverId),
        search: {
          list: mode,
          conversationId: conversationId ?? undefined,
          conversationServerId:
            conversationId && serverId !== history.serverId
              ? serverId
              : undefined,
        },
      });
    },
    [navigate, selectedGuildId, history.serverId],
  );

  useEffect(() => {
    const result = askMutation.recoveredResult;
    if (!result || !selectedGuildId) return;
    setDraft((current) => (current === askMutation.question ? "" : current));
    trpcUtils.ask.listConversations.invalidate({ serverId: history.serverId });
    trpcUtils.ask.getConversation.setData(
      { serverId: selectedGuildId, conversationId: result.conversationId },
      buildConversationMessagesUpdate(result.conversation, result.messages),
    );
    void trpcUtils.ask.getConversation.invalidate({
      serverId: selectedGuildId,
      conversationId: result.conversationId,
    });
    navigateToConversation(result.conversationId, "mine");
    setOptimisticMessages([]);
  }, [
    askMutation.recoveredResult,
    askMutation.question,
    setDraft,
    history.serverId,
    selectedGuildId,
    trpcUtils,
    navigateToConversation,
  ]);
  useEffect(() => {
    if (
      askMutation.isPending &&
      askMutation.question &&
      !optimisticMessages.length
    ) {
      setOptimisticMessages([
        {
          id: "restored-question",
          role: "user",
          text: askMutation.question,
          createdAt: new Date().toISOString(),
        },
      ]);
    }
  }, [askMutation.isPending, askMutation.question, optimisticMessages.length]);

  const handleListModeChange = useCallback(
    (mode: ListMode) => {
      setIsCreatingNew(false);
      setNewConversationRequested(false);
      if (allHistory) {
        const archived =
          mode === "archived" ? archivedConversations[0] : undefined;
        navigateToConversation(archived?.id ?? null, mode, archived?.serverId);
        return;
      }
      const nextId = resolveNextConversationId({
        mode,
        activeId,
        activeConversations,
        archivedConversations,
        sharedConversations,
      });
      navigateToConversation(nextId, mode);
    },
    [
      allHistory,
      activeId,
      activeConversations,
      archivedConversations,
      sharedConversations,
      navigateToConversation,
    ],
  );

  const listIds = useMemo(
    () =>
      resolveListIds({
        listMode,
        activeConversations,
        archivedConversations,
        sharedConversations,
      }),
    [listMode, activeConversations, archivedConversations, sharedConversations],
  );

  const filteredMine = useMemo(
    () =>
      historyRows(
        optimisticConversation
          ? [
              { ...optimisticConversation, serverId: selectedGuildId },
              ...activeConversations,
            ]
          : activeConversations,
        labels,
        query,
      ),
    [
      query,
      activeConversations,
      optimisticConversation,
      selectedGuildId,
      labels,
    ],
  );

  const filteredArchived = useMemo(
    () => historyRows(archivedConversations, labels, query),
    [query, archivedConversations, labels],
  );

  const filteredShared = useMemo(
    () =>
      filterConversationsByQuery({
        query,
        source: sharedConversations,
        toSearchText: (conv) =>
          `${conv.title} ${conv.summary} ${conv.ownerTag ?? ""}`,
      }),
    [query, sharedConversations],
  );

  const displayTitle = resolveDisplayTitle(
    activeConversation,
    optimisticConversation,
  );
  const isArchived = Boolean(activeConversation?.archivedAt);
  const publicSharingEnabled =
    maySharePublicly &&
    conversationReady(listState) &&
    !activeMessages.some(
      (message) =>
        message.sourceMeetingIds?.length || message.citations?.length,
    );
  const activeVisibility = activeConversation?.visibility ?? "private";
  const shareDisplayVisibility = resolveShareDisplayVisibility(
    activeVisibility,
    publicSharingEnabled,
  );
  const isShared = activeVisibility !== "private";
  const shareBadgeLabel = resolveShareBadgeLabel(shareDisplayVisibility);
  const shareActionDisabled = resolveShareActionDisabled({
    selectedGuildId,
    activeConversation,
    listMode,
    isArchived,
    sharingEnabled,
    askAccessAllowed,
  });
  const origin = typeof window !== "undefined" ? window.location.origin : null;
  const { shareUrl } = resolveShareUrls({
    origin,
    selectedGuildId,
    activeConversation,
    shareDisplayVisibility,
  });
  const canExport = resolveCanExport(activeConversation, listMode);
  const allowOptimistic = resolveAllowOptimistic(listMode, isArchived);
  const activeConversationId = activeConversation?.id ?? activeId;
  const feedbackKeyForMessage = useCallback(
    (messageId: string) =>
      activeConversationId ? `${activeConversationId}:${messageId}` : messageId,
    [activeConversationId],
  );
  const feedbackStateForMessage = useCallback(
    (messageId: string) =>
      feedbackByMessage[feedbackKeyForMessage(messageId)] ?? null,
    [feedbackByMessage, feedbackKeyForMessage],
  );
  const feedbackEnabled =
    listMode === "mine" && Boolean(activeConversationId) && !isArchived;
  const displayMessages = useMemo(() => {
    const pending = allowOptimistic ? askMutation.isPending : false;
    return buildDisplayMessages({
      activeConversation,
      activeId,
      activeMessages,
      optimisticMessages:
        allowOptimistic && !askMutation.recoveryError
          ? [
              ...optimisticMessages.map((message) =>
                message.role === "user" &&
                askMutation.isPending &&
                askMutation.question
                  ? { ...message, text: askMutation.question }
                  : message,
              ),
              ...(pending && askMutation.text
                ? [
                    {
                      id: "active-run",
                      role: "chronote" as const,
                      text: askMutation.text,
                      createdAt: new Date().toISOString(),
                    },
                  ]
                : []),
            ]
          : [],
      isPending: pending && !askMutation.text,
    });
  }, [
    activeConversation,
    activeId,
    activeMessages,
    optimisticMessages,
    askMutation.isPending,
    askMutation.text,
    askMutation.recoveryError,
    askMutation.question,
    allowOptimistic,
  ]);

  const startingVisible = canShowAskStarting({
    serverId: selectedGuildId,
    listMode,
    isArchived,
    listBusy,
    conversationBusy,
    listError,
    conversationError,
    askAccessAllowed,
  });
  const {
    startingContextQuery,
    pickerProps: picker,
    verifiedContext,
    checkingContext,
  } = useAskMeetingPicker({
    onContextRemoved: () =>
      setErrorMessage(
        "We removed a meeting because we couldn't verify access. Review your question before sending.",
      ),
    selectedGuildId,
    askAccessAllowed,
    searchEnabled,
    startingVisible,
    settingsReady: settingsQuery.isSuccess,
    messageCount: displayMessages.length,
    meetingQuery,
    debouncedMeetingQuery,
    meetingCursor,
    contextMeetings,
    setMeetingQuery,
    setMeetingCursor,
    setContextMeetings,
    setDraft,
    inputRef,
    pickerOpen,
  });

  const pickerProps = { ...picker, sources: guilds };
  const scroll = useAskPageEffects({
    autoSelect: canSelectFromHistory(
      history,
      listState,
      activeId,
      draft,
      askMutation.isPending,
    ),
    focusReady: resolveAskFocusReady({
      ready: settingsQuery.isSuccess,
      listError,
      shareModalOpen,
      archiveModalOpen,
      feedbackModalOpen,
      pickerOpen,
    }),
    selectedGuildId,
    askAccessAllowed,
    listMode,
    sharingEnabled,
    activeId,
    activeConversation,
    activeConversations,
    archivedConversations,
    sharedConversations,
    listIds,
    listBusy,
    conversationBusy,
    isCreatingNew,
    newConversationRequested,
    askPending: askMutation.isPending,
    highlightedMessageId,
    displayMessagesLength: displayMessages.length,
    streamContentLength: askMutation.text.length,
    chatViewportRef,
    inputRef,
    navigateToConversation,
    setOptimisticMessages,
    setOptimisticConversation,
    setIsCreatingNew,
    setNewConversationRequested,
    setRenameDraft,
    setRenaming,
    setRenameError,
    setArchiveError,
    optimisticMessages,
    activeMessages,
  });

  const submitAskFeedback = useCallback(
    async (
      rating: "up" | "down",
      conversationId: string,
      messageId: string,
      comment?: string,
    ) => {
      if (!selectedGuildId) return;
      try {
        await feedbackMutation.mutateAsync({
          serverId: selectedGuildId,
          conversationId,
          messageId,
          rating,
          comment,
        });
        setFeedbackByMessage((prev) => ({
          ...prev,
          [`${conversationId}:${messageId}`]: rating,
        }));
        notifications.show({
          color: "green",
          message: "Thanks for the feedback.",
        });
      } catch {
        notifications.show({
          color: "red",
          message: "Unable to submit feedback right now.",
        });
      }
    },
    [feedbackMutation, selectedGuildId],
  );

  const handleAskFeedbackUp = useCallback(
    (messageId: string) => {
      if (!activeConversationId) return;
      void submitAskFeedback("up", activeConversationId, messageId);
    },
    [activeConversationId, submitAskFeedback],
  );

  const handleAskFeedbackDown = useCallback(
    (messageId: string) => {
      if (!activeConversationId) return;
      setPendingFeedback({ conversationId: activeConversationId, messageId });
      setFeedbackDraft("");
      setFeedbackModalOpen(true);
    },
    [activeConversationId],
  );

  const handleAskFeedbackSubmit = useCallback(async () => {
    if (!pendingFeedback) return;
    await submitAskFeedback(
      "down",
      pendingFeedback.conversationId,
      pendingFeedback.messageId,
      feedbackDraft,
    );
    setFeedbackModalOpen(false);
    setPendingFeedback(null);
    setFeedbackDraft("");
  }, [feedbackDraft, pendingFeedback, submitAskFeedback]);
  const actions = useAskActions({
    historyScope: history.serverId,
    onNewRun: askMutation.reset,
    onAskAccepted: () => setContextMeetings([]),
    contextMeetingIds: verifiedContext.map(contextSelection),
    checkingContext,
    selectedGuildId,
    listMode,
    askAccessAllowed,
    isArchived,
    displayTitle,
    shareDisplayVisibility,
    shareBadgeLabel,
    shareActionDisabled,
    shareUrl,
    activeVisibility,
    isShared,
    sharingEnabled,
    publicSharingEnabled,
    canExport,
    displayMessages,
    activeConversation,
    activeId,
    sharedMeta,
    conversationError,
    highlightedMessageId,
    chatViewportRef,
    inputRef,
    showFeedback: feedbackEnabled,
    feedbackState: feedbackStateForMessage,
    feedbackPending: feedbackMutation.isPending,
    onFeedbackUp: handleAskFeedbackUp,
    onFeedbackDown: handleAskFeedbackDown,
    draft,
    setDraft,
    errorMessage,
    setErrorMessage,
    renameDraft,
    setRenameDraft,
    renaming,
    setRenaming,
    renameError,
    setRenameError,
    shareError,
    setShareError,
    archiveError,
    setArchiveError,
    shareModalOpen,
    setShareModalOpen,
    archiveModalOpen,
    setArchiveModalOpen,
    archiveNextState,
    setArchiveNextState,
    setOptimisticMessages,
    setOptimisticConversation,
    setIsCreatingNew,
    setNewConversationRequested,
    navigateToConversation,
    trpcUtils,
    askMutation,
    renameMutation,
    shareMutation,
    archiveMutation,
  });

  return (
    <>
      <AskPageLayout
        drawer={history.drawer}
        scopePicker={
          <AskScopePicker
            value={history.serverId}
            disabled={askMutation.isPending}
            onChange={(scope) =>
              void navigate({
                ...askLocation(scope),
                search: { newChat: true },
              })
            }
          />
        }
        shareModalProps={actions.shareModalProps}
        archiveModalProps={actions.archiveModalProps}
        listMode={listMode}
        query={query}
        onQueryChange={setQuery}
        mineConversations={filteredMine}
        archivedConversations={filteredArchived}
        sharedConversations={filteredShared}
        listBusy={listState.listBusy}
        listError={listState.listError}
        onRetryList={retryHistory}
        activeId={activeId}
        onNewConversation={() => {
          setContextMeetings([]);
          actions.handleNewConversation();
        }}
        onNavigateConversation={(id, mode, serverId) => {
          setContextMeetings([]);
          navigateToConversation(id, mode, serverId);
        }}
        onListModeChange={(mode) => {
          setContextMeetings([]);
          handleListModeChange(mode);
        }}
        sharingEnabled={!allHistory && sharingEnabled}
        askAccessAllowed={allHistory || askAccessAllowed}
        conversationPaneProps={{
          ...actions.conversationPaneProps,
          ...askMutation.paneProps,
          threadState,
          scroll,
          referenceProps,
          modeNotice: (
            <AskModeNotice
              ready={settingsQuery.isSuccess}
              agentEnabled={agentEnabled}
            />
          ),
          startingContent: (
            <AskStartingContext
              visible={startingVisible}
              agentEnabled={agentEnabled}
              query={startingContextQuery}
              pickerProps={pickerProps}
            />
          ),
          contextAction: (
            <AskContextAction
              searchEnabled={searchEnabled}
              listMode={listMode}
              isArchived={isArchived}
              pending={askMutation.isPending}
              onOpen={() => setPickerOpen(true)}
            />
          ),
          contextChips: (
            <AskContextChips
              sources={guilds}
              meetings={verifiedContext}
              listMode={listMode}
              isArchived={isArchived}
              pending={askMutation.isPending}
              onRemove={(id) => {
                setContextMeetings((current) =>
                  current.filter((item) => contextKey(item) !== id),
                );
                inputRef.current?.focus({ preventScroll: true });
              }}
            />
          ),
        }}
      />
      <AskContextModal
        opened={pickerOpen}
        searchEnabled={searchEnabled}
        onClose={() => setPickerOpen(false)}
        pickerProps={pickerProps}
      />
      <Modal
        opened={feedbackModalOpen}
        onClose={() => {
          setFeedbackModalOpen(false);
          setPendingFeedback(null);
          setFeedbackDraft("");
        }}
        title="Ask feedback"
        centered
      >
        <Stack gap="md">
          <Textarea
            label="What could be better? (optional)"
            placeholder="Share details to help improve the answer."
            value={feedbackDraft}
            onChange={(event) => setFeedbackDraft(event.currentTarget.value)}
            minRows={4}
            maxLength={1000}
          />
          <Group justify="flex-end">
            <Button
              variant="default"
              onClick={() => {
                setFeedbackModalOpen(false);
                setPendingFeedback(null);
                setFeedbackDraft("");
              }}
              disabled={feedbackMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              color="red"
              onClick={handleAskFeedbackSubmit}
              loading={feedbackMutation.isPending}
            >
              Send feedback
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

function useAskLocation(historyScope: string) {
  const search = useSearch({ strict: false });
  const listMode = resolveListMode(search.list ?? null);
  const searchConversationId = search.conversationId || null;
  const unified = historyScope === ALL_MEETINGS;
  return {
    chatScope:
      unified && searchConversationId
        ? search.conversationServerId || ALL_MEETINGS
        : historyScope,
    listMode: unified && listMode === "shared" ? ("mine" as const) : listMode,
    highlightedMessageId: search.messageId ?? null,
    searchConversationId,
    newChat: Boolean(search.newChat && !searchConversationId),
  };
}
