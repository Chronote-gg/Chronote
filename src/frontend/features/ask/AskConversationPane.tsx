import { ActionIcon, Stack } from "@mantine/core";
import { IconArrowDown } from "@tabler/icons-react";
import type { RefObject, ReactNode } from "react";
import type { useChatScroll } from "./useChatScroll";
import type {
  AskConversation,
  AskConversationVisibility,
  AskMessage,
  AskSharedConversation,
} from "../../../types/ask";
import type { ListMode } from "../../utils/askLinks";
import type { useAskConversationQueries } from "./useAskConversationQueries";
import { AskComposer, type AskComposerProps } from "./AskComposer";
import { AskConversationHeader } from "./AskConversationHeader";
import { AskConversationNotices } from "./AskConversationNotices";
import classes from "./AskConversationPane.module.css";
import { AskMessageList } from "./AskMessageList";

type AskConversationPaneProps = {
  scopePicker?: ReactNode;
  historyButton?: ReactNode;
  scroll?: ReturnType<typeof useChatScroll>;
  threadState?: ReturnType<typeof useAskConversationQueries>["threadState"];
  referenceProps?: AskComposerProps["referenceProps"];
  startingContent?: ReactNode;
  modeNotice?: ReactNode;
  historyDescription?: string;
  contextChips?: ReactNode;
  checkingContext?: boolean;
  contextAction?: ReactNode;
  onStop?: () => void;
  activity?: string;
  listMode: ListMode;
  activeConversation: AskConversation | null;
  sharedMeta: AskSharedConversation | null;
  displayTitle: string;
  isShared: boolean;
  shareDisplayVisibility: AskConversationVisibility;
  shareBadgeLabel: string;
  isArchived: boolean;
  shareActionDisabled: boolean;
  canExport: boolean;
  renaming: boolean;
  showRename: boolean;
  renameDraft: string;
  renameError: string | null;
  archiveError: string | null;
  selectedGuildId: string | null;
  renameLoading: boolean;
  archiveLoading: boolean;
  askAccessAllowed: boolean;
  sharingEnabled: boolean;
  conversationError: unknown;
  displayMessages: AskMessage[];
  highlightedMessageId: string | null;
  onCopyLink: (messageId?: string) => void;
  onCopyResponse: (text: string) => void;
  showFeedback?: boolean;
  feedbackState?: (messageId: string) => "up" | "down" | null;
  feedbackPending?: boolean;
  onFeedbackUp?: (messageId: string) => void;
  onFeedbackDown?: (messageId: string) => void;
  chatViewportRef: RefObject<HTMLDivElement | null>;
  draft: string;
  errorMessage: string | null;
  askPending: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onAsk: () => void;
  onDraftChange: (value: string) => void;
  onRenameDraftChange: (value: string) => void;
  onRenameSave: () => void;
  onRenameCancel: () => void;
  onRenameStart: () => void;
  onShareOpen: () => void;
  onArchiveOpen: () => void;
  onNewConversation: () => void;
  onExport: (format: "json" | "text") => void;
};

export function AskConversationPane({
  referenceProps,
  startingContent,
  modeNotice,
  historyDescription,
  contextChips,
  checkingContext,
  contextAction,
  onStop,
  activity,
  scopePicker,
  historyButton,
  scroll,
  threadState,
  listMode,
  activeConversation,
  sharedMeta,
  displayTitle,
  isShared,
  shareDisplayVisibility,
  shareBadgeLabel,
  isArchived,
  shareActionDisabled,
  canExport,
  renaming,
  showRename,
  renameDraft,
  renameError,
  archiveError,
  selectedGuildId,
  renameLoading,
  archiveLoading,
  askAccessAllowed,
  sharingEnabled,
  conversationError,
  displayMessages,
  highlightedMessageId,
  onCopyLink,
  onCopyResponse,
  showFeedback = false,
  feedbackState,
  feedbackPending = false,
  onFeedbackUp,
  onFeedbackDown,
  chatViewportRef,
  draft,
  errorMessage,
  askPending,
  inputRef,
  onAsk,
  onDraftChange,
  onRenameDraftChange,
  onRenameSave,
  onRenameCancel,
  onRenameStart,
  onShareOpen,
  onArchiveOpen,
  onNewConversation,
  onExport,
}: AskConversationPaneProps) {
  return (
    <section
      className={classes.pane}
      aria-label="Conversation"
      data-testid="ask-pane"
    >
      <header className={classes.bar}>
        <div className={classes.tools}>
          {historyButton}
          {scopePicker}
        </div>
        <AskConversationHeader
          listMode={listMode}
          activeConversation={activeConversation}
          displayTitle={displayTitle}
          isShared={isShared}
          shareDisplayVisibility={shareDisplayVisibility}
          shareBadgeLabel={shareBadgeLabel}
          isArchived={isArchived}
          shareActionDisabled={shareActionDisabled}
          canExport={canExport}
          renaming={renaming}
          showRename={showRename}
          renameDraft={renameDraft}
          selectedGuildId={selectedGuildId}
          renameLoading={renameLoading}
          archiveLoading={archiveLoading}
          onRenameDraftChange={onRenameDraftChange}
          onRenameSave={onRenameSave}
          onRenameCancel={onRenameCancel}
          onRenameStart={onRenameStart}
          onShareOpen={onShareOpen}
          onArchiveOpen={onArchiveOpen}
          onExport={onExport}
        />
      </header>
      <Stack gap={8} className={classes.content}>
        <AskConversationNotices
          listMode={listMode}
          sharedMeta={sharedMeta}
          isShared={isShared}
          sharingEnabled={sharingEnabled}
          renameError={renameError}
          archiveError={archiveError}
          activeConversation={activeConversation}
          isArchived={isArchived}
          onNewConversation={onNewConversation}
        />
        {modeNotice}
        <div className={classes.thread}>
          <AskMessageList
            threadState={threadState}
            activity={activity}
            serverId={selectedGuildId}
            emptyContent={startingContent}
            askAccessAllowed={askAccessAllowed}
            listMode={listMode}
            sharingEnabled={sharingEnabled}
            conversationError={conversationError}
            displayMessages={displayMessages}
            highlightedMessageId={highlightedMessageId}
            onCopyLink={onCopyLink}
            onCopyResponse={onCopyResponse}
            showFeedback={showFeedback}
            feedbackState={feedbackState}
            feedbackPending={feedbackPending}
            onFeedbackUp={onFeedbackUp}
            onFeedbackDown={onFeedbackDown}
            viewportRef={chatViewportRef}
          />
          {scroll?.away && (
            <ActionIcon
              className={classes.jump}
              radius="xl"
              size="lg"
              variant="default"
              onClick={scroll.jump}
              aria-label="Jump to latest message"
            >
              <IconArrowDown size={17} />
            </ActionIcon>
          )}
        </div>
        <div className={classes.composer}>
          <AskComposer
            referenceProps={referenceProps}
            contextChips={contextChips}
            checkingContext={checkingContext}
            historyDescription={historyDescription}
            contextAction={contextAction}
            onStop={onStop}
            listMode={listMode}
            isArchived={isArchived}
            askAccessAllowed={
              askAccessAllowed && !conversationError && !threadState?.loading
            }
            selectedGuildId={selectedGuildId}
            draft={draft}
            onDraftChange={onDraftChange}
            onAsk={onAsk}
            askPending={askPending}
            errorMessage={errorMessage}
            inputRef={inputRef}
          />
        </div>
      </Stack>
    </section>
  );
}

export type { AskConversationPaneProps };
