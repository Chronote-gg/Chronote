import { Button, Group, Stack, Text, Textarea } from "@mantine/core";
import { IconSparkles } from "@tabler/icons-react";
import type { RefObject, ReactNode } from "react";
import { uiControls } from "../../uiTokens";
import type { ListMode } from "../../utils/askLinks";

type AskComposerProps = {
  contextChips?: ReactNode;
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
  contextChips,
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
      {contextChips}
      <Textarea
        placeholder={
          listMode === "shared"
            ? "Shared threads are read only."
            : isArchived
              ? "Archived chats are read only."
              : "Ask about decisions, action items, or what was discussed..."
        }
        minRows={3}
        value={draft}
        onChange={(event) => onDraftChange(event.currentTarget.value)}
        disabled={disabled}
        ref={inputRef}
        data-testid="ask-input"
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void onAsk();
          }
        }}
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
        <Text size="xs" c="dimmed" style={{ flex: "1 1 240px", minWidth: 0 }}>
          {historyDescription} Press Ctrl+Enter to send.
        </Text>
        {contextAction}
        {askPending && onStop ? (
          <Button variant="default" onClick={onStop} data-testid="ask-stop">
            Stop
          </Button>
        ) : (
          <Button
            variant="gradient"
            gradient={{ from: "brand", to: "violet" }}
            leftSection={<IconSparkles style={uiControls.iconSmall} />}
            onClick={onAsk}
            disabled={!draft.trim() || disabled}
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
