import { Stack, Text } from "@mantine/core";
import { QuestionComposer } from "./QuestionComposer";
import type { useAskReferences } from "./useAskReferences";
import type { RefObject, ReactNode } from "react";
import type { ListMode } from "../../utils/askLinks";

type AskComposerProps = {
  referenceProps?: ReturnType<typeof useAskReferences>;
  contextChips?: ReactNode;
  checkingContext?: boolean;
  historyDescription?: string;
  contextAction?: ReactNode;
  onStop?: () => void;
  listMode: ListMode;
  isArchived: boolean;
  askAccessAllowed: boolean;
  selectedGuildId: string | null;
  draft: string;
  onDraftChange: (value: string) => void;
  onAsk: () => void;
  askPending: boolean;
  errorMessage: string | null;
  inputRef: RefObject<HTMLTextAreaElement | null>;
};

export function AskComposer({
  referenceProps,
  contextChips,
  checkingContext,
  historyDescription,
  contextAction,
  onStop,
  listMode,
  isArchived,
  askAccessAllowed,
  selectedGuildId,
  draft,
  onDraftChange,
  onAsk,
  askPending,
  errorMessage,
  inputRef,
}: AskComposerProps) {
  const disabled =
    !selectedGuildId || !askAccessAllowed || listMode !== "mine" || isArchived;
  return (
    <Stack gap={6}>
      {historyDescription && (
        <Text size="xs" c="dimmed" truncate title={historyDescription}>
          {historyDescription}
        </Text>
      )}
      {checkingContext ? (
        <Text size="xs" role="status">
          Checking meeting access...
        </Text>
      ) : (
        contextChips
      )}
      <QuestionComposer
        mode="thread"
        references={[]}
        {...referenceProps}
        placeholder={
          listMode === "shared"
            ? "Shared threads are read only."
            : isArchived
              ? "Archived chats are read only."
              : "Ask about a meeting, #channel or @person…"
        }
        value={askPending ? "" : draft}
        pending={askPending}
        onStop={onStop}
        contextAction={contextAction}
        onChange={onDraftChange}
        disabled={disabled}
        inputRef={inputRef}
        onSend={onAsk}
        sendDisabled={checkingContext}
      />
      {errorMessage ? (
        <Text size="sm" c="red" role="alert">
          {errorMessage}
        </Text>
      ) : null}
    </Stack>
  );
}

export type { AskComposerProps };
