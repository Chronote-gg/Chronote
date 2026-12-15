import { useAuthNavigationBlocker } from "../hooks/useAuthNavigationBlocker";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Group, Modal, Stack, Textarea } from "@mantine/core";
import type { AskContextMeeting } from "../features/ask/AskStartingState";
import {
  AskModeNotice,
  AskStartingContext,
  AskContextAction,
  AskContextChips,
  AskContextModal,
} from "../features/ask/AskContextControls";
import { useDebouncedValue } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { AskPageLayout } from "../features/ask/AskPageLayout";
import { AskMeetingLink } from "../features/ask/AskMeetingLink";
import { buildConversationMessagesUpdate } from "../features/ask/askConversationUtils";
import {
  resolveAskCapabilities,
  useAskRequest,
} from "../features/ask/useAskRequest";
import {
  canShowAskStarting,
  useAskMeetingPicker,
} from "../features/ask/useAskMeetingPicker";
import { useAskActions } from "../features/ask/useAskActions";
import { useAskPageEffects } from "../features/ask/useAskPageEffects";
import { trpc } from "../services/trpc";
import { useGuildContext } from "../contexts/GuildContext";
import type { AskConversation, AskMessage } from "../../types/ask";
import { buildDisplayMessages, type ListMode } from "../utils/askLinks";
import {
  resolveAskFocusReady,
  resolveAskSearch,
  filterConversationsByQuery,
  prependOptimisticConversation,
  resolveAllowOptimistic,
  resolveCanExport,
  resolveConversationData,
  resolveDisplayTitle,
  resolveListIds,
  resolveListState,
  resolveNextConversationId,
  resolveShareActionDisabled,
  resolveShareBadgeLabel,
  resolveShareDisplayVisibility,
  resolveShareUrls,
} from "../features/ask/askPageState";

export default function Ask() {
  const { selectedGuildId, guilds } = useGuildContext();
  const trpcUtils = trpc.useUtils();
  const navigate = useNavigate();
  const search = useSearch({ from: "/portal/server/$serverId/ask" });
  const { listMode, highlightedMessageId, searchConversationId, linkedId } =
    resolveAskSearch(search);
  const [query, setQuery] = useState("");
  const [meetingQuery, setMeetingQuery] = useState("");
  const [debouncedMeetingQuery] = useDebouncedValue(meetingQuery, 300);
  const [meetingCursor, setMeetingCursor] = useState<string | undefined>();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [contextMeetings, setContextMeetings] = useState<AskContextMeeting[]>(
    [],
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  useEffect(() => {
    setContextMeetings([]);
    setMeetingQuery("");
    setMeetingCursor(undefined);
    setPickerOpen(false);
    if (searchConversationId) setIsCreatingNew(false);
  }, [selectedGuildId, searchConversationId, listMode]);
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
  const selectedGuild = selectedGuildId
    ? (guilds.find((guild) => guild.id === selectedGuildId) ?? null)
    : null;
  const canManage = selectedGuild?.canManage ?? false;

  const settingsQuery = trpc.ask.settings.useQuery(
    { serverId: selectedGuildId ?? "" },
    { enabled: Boolean(selectedGuildId) },
  );
  const { agentEnabled, searchEnabled } = resolveAskCapabilities(
    settingsQuery.data,
  );
  const askMembersEnabled = settingsQuery.data?.askMembersEnabled ?? true;
  const askSharingPolicy = settingsQuery.data?.askSharingPolicy ?? "server";
  const sharingEnabled = askSharingPolicy !== "off";
  const publicSharingEnabled = askSharingPolicy === "public";
  const askAccessAllowed = canManage || askMembersEnabled;

  const listQuery = trpc.ask.listConversations.useQuery(
    { serverId: selectedGuildId ?? "" },
    {
      enabled: Boolean(selectedGuildId && askAccessAllowed),
      staleTime: 30_000,
    },
  );
  const sharedListQuery = trpc.ask.listSharedConversations.useQuery(
    { serverId: selectedGuildId ?? "" },
    {
      enabled: Boolean(
        selectedGuildId &&
        askAccessAllowed &&
        sharingEnabled &&
        listMode === "shared",
      ),
      staleTime: 30_000,
    },
  );
  const conversationQuery = trpc.ask.getConversation.useQuery(
    { serverId: selectedGuildId ?? "", conversationId: activeId ?? "" },
    {
      enabled: Boolean(
        selectedGuildId &&
        askAccessAllowed &&
        activeId &&
        listMode !== "shared",
      ),
      staleTime: 30_000,
      placeholderData: (prev) =>
        prev?.conversation?.id === activeId ? prev : undefined,
    },
  );
  const sharedConversationQuery = trpc.ask.getSharedConversation.useQuery(
    { serverId: selectedGuildId ?? "", conversationId: activeId ?? "" },
    {
      enabled: Boolean(
        selectedGuildId &&
        askAccessAllowed &&
        activeId &&
        listMode === "shared" &&
        sharingEnabled,
      ),
      staleTime: 30_000,
      placeholderData: (prev) =>
        prev?.conversation?.id === activeId ? prev : undefined,
    },
  );
  const askMutation = useAskRequest({
    agentEnabled,
    serverId: selectedGuildId,
    conversationId: activeId,
    errorMessage,
    setErrorMessage,
  });
  const renameMutation = trpc.ask.rename.useMutation();
  const shareMutation = trpc.ask.setVisibility.useMutation();
  const archiveMutation = trpc.ask.setArchived.useMutation();
  const feedbackMutation = trpc.feedback.submitAsk.useMutation();

  const mineConversations = listQuery.data?.conversations ?? [];
  const sharedConversations = sharedListQuery.data?.conversations ?? [];
  const listState = resolveListState({
    listMode,
    listQuery,
    sharedListQuery,
    conversationQuery,
    sharedConversationQuery,
  });
  const activeConversations = useMemo(
    () => mineConversations.filter((conv) => !conv.archivedAt),
    [mineConversations],
  );
  const archivedConversations = useMemo(
    () => mineConversations.filter((conv) => conv.archivedAt),
    [mineConversations],
  );
  const { listBusy, conversationBusy, listError, conversationError } =
    listState;
  const { activeConversation, activeMessages, sharedMeta } =
    resolveConversationData({
      listMode,
      isCreatingNew,
      activeId,
      conversationData: conversationQuery.data,
      sharedConversationData: sharedConversationQuery.data,
    });

  const navigateToConversation = useCallback(
    (conversationId: string | null, mode: ListMode) => {
      if (!selectedGuildId) return;
      navigate({
        to: "/portal/server/$serverId/ask",
        params: { serverId: selectedGuildId },
        search: (prev) => ({
          ...prev,
          list: mode,
          conversationId: conversationId ?? undefined,
          messageId: undefined,
          contextMeetingId: undefined,
        }),
      });
    },
    [navigate, selectedGuildId],
  );

  useEffect(() => {
    const result = askMutation.recoveredResult;
    if (!result || !selectedGuildId) return;
    trpcUtils.ask.listConversations.invalidate({ serverId: selectedGuildId });
    trpcUtils.ask.getConversation.setData(
      { serverId: selectedGuildId, conversationId: result.conversationId },
      buildConversationMessagesUpdate(result.conversation, result.messages),
    );
    void trpcUtils.ask.getConversation.invalidate({
      serverId: selectedGuildId,
      conversationId: result.conversationId,
    });
    navigateToConversation(result.conversationId, "mine");
    setIsCreatingNew(false);
    setOptimisticMessages([]);
  }, [
    askMutation.recoveredResult,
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
      filterConversationsByQuery({
        query,
        source: prependOptimisticConversation(
          activeConversations,
          optimisticConversation,
        ),
        toSearchText: (conv) => `${conv.title} ${conv.summary}`,
      }),
    [query, activeConversations, optimisticConversation],
  );

  const filteredArchived = useMemo(
    () =>
      filterConversationsByQuery({
        query,
        source: archivedConversations,
        toSearchText: (conv) => `${conv.title} ${conv.summary}`,
      }),
    [query, archivedConversations],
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
      optimisticMessages: allowOptimistic
        ? [
            ...optimisticMessages.map((message) =>
              message.role === "user" &&
              askMutation.isPending &&
              askMutation.question
                ? { ...message, text: askMutation.question }
                : message,
            ),
            ...(askMutation.text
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
  const { startingContextQuery, pickerProps } = useAskMeetingPicker({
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

  useAskPageEffects({
    focusReady: resolveAskFocusReady({
      ready: settingsQuery.isSuccess,
      listError,
      shareModalOpen,
      archiveModalOpen,
      feedbackModalOpen,
      pickerOpen: pickerOpen || Boolean(linkedId),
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
    isCreatingNew: isCreatingNew || Boolean(linkedId),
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
    onNewRun: askMutation.reset,
    onAskAccepted: () => setContextMeetings([]),
    contextMeetingIds: contextMeetings.map((meeting) => meeting.id),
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
    listBusy,
    conversationBusy,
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
        shareModalProps={actions.shareModalProps}
        archiveModalProps={actions.archiveModalProps}
        listMode={listMode}
        query={query}
        onQueryChange={setQuery}
        mineConversations={filteredMine}
        archivedConversations={filteredArchived}
        sharedConversations={filteredShared}
        listBusy={listBusy}
        listError={listError}
        activeId={activeId}
        onNewConversation={() => {
          setContextMeetings([]);
          actions.handleNewConversation();
        }}
        onNavigateConversation={(id, mode) => {
          setContextMeetings([]);
          setIsCreatingNew(false);
          navigateToConversation(id, mode);
        }}
        onListModeChange={(mode) => {
          setContextMeetings([]);
          handleListModeChange(mode);
        }}
        sharingEnabled={sharingEnabled}
        askAccessAllowed={askAccessAllowed}
        conversationPaneProps={{
          ...actions.conversationPaneProps,
          ...askMutation.paneProps,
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
              meetings={contextMeetings}
              listMode={listMode}
              isArchived={isArchived}
              pending={askMutation.isPending}
              onRemove={(id) => {
                setContextMeetings((current) =>
                  current.filter((item) => item.id !== id),
                );
                inputRef.current?.focus();
              }}
            />
          ),
        }}
      />
      <AskMeetingLink
        id={linkedId}
        pending={askMutation.isPending}
        onUse={(meeting) => {
          setContextMeetings([meeting]);
          setIsCreatingNew(true);
          setNewConversationRequested(true);
          setErrorMessage(null);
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
