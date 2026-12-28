import { Button, Group, Stack, Text } from "@mantine/core";
import { IconArrowUp } from "@tabler/icons-react";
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
  activity?: string;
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
  historyDescription = "Searches accessible meeting history.",
  contextAction,
  onStop,
  activity,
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
    !selectedGuildId ||
    !askAccessAllowed ||
    listMode !== "mine" ||
    isArchived ||
    askPending;
  return (
    <Stack gap="sm">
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
        value={draft}
        onChange={onDraftChange}
        disabled={disabled}
        inputRef={inputRef}
        onSend={onAsk}
        sendDisabled={checkingContext}
      />
      {activity ? (
        <Text size="xs" role="status">
          {activity}
        </Text>
      ) : null}
      {errorMessage ? (
        <Text size="xs" c="red">
          {errorMessage}
        </Text>
      ) : null}
      <Group justify="space-between" align="center" wrap="wrap">
        <Text
          size="xs"
          c="dimmed"
          lineClamp={2}
          title={historyDescription}
          style={{ flex: "1 1 240px", minWidth: 0, overflowWrap: "anywhere" }}
        >
          {historyDescription}
          <Text span inherit visibleFrom="sm">
            {" "}
            Press Ctrl+Enter to send.
          </Text>
        </Text>
        {contextAction}
        {askPending && onStop ? (
          <Button variant="default" onClick={onStop} data-testid="ask-stop">
            Stop
          </Button>
        ) : (
          <Button
            variant="filled"
            leftSection={<IconArrowUp size={16} />}
            onClick={onAsk}
            disabled={!draft.trim() || disabled || checkingContext}
            loading={askPending}
            data-testid="ask-send"
          >
            Ask
          </Button>
        )}
      </Group>
    </Stack>
  );
}

export type { AskComposerProps };
