import { ActionIcon, Group, Text } from "@mantine/core";
import {
  IconCopy,
  IconLink,
  IconThumbDown,
  IconThumbUp,
} from "@tabler/icons-react";
import { Working } from "./QuestionComposer";
import styles from "./AskMessageBubble.module.css";
import MarkdownBody, {
  type MarkdownLinkHandler,
} from "../../components/MarkdownBody";
import type { AskMessage } from "../../../types/ask";
import { formatTime } from "../../utils/askLinks";

type AskMessageBubbleProps = {
  message: AskMessage;
  roleLabels: { user: string; chronote: string };
  highlighted: boolean;
  compact?: boolean;
  showActions?: boolean;
  showFeedback?: boolean;
  feedbackState?: "up" | "down" | null;
  feedbackPending?: boolean;
  onFeedbackUp?: (messageId: string) => void;
  onFeedbackDown?: (messageId: string) => void;
  linkHandler?: MarkdownLinkHandler;
  onCopyLink?: (messageId: string) => void;
  onCopyResponse?: (text: string) => void;
};

type AskMessageActionsProps = Pick<
  AskMessageBubbleProps,
  | "message"
  | "feedbackState"
  | "feedbackPending"
  | "onFeedbackUp"
  | "onFeedbackDown"
  | "onCopyLink"
  | "onCopyResponse"
> & { feedbackEnabled: boolean };

function AskMessageActions({
  message,
  feedbackEnabled,
  feedbackState = null,
  feedbackPending = false,
  onFeedbackUp,
  onFeedbackDown,
  onCopyLink,
  onCopyResponse,
}: AskMessageActionsProps) {
  return (
    <Group gap={2} wrap="nowrap">
      <ActionIcon
        size="md"
        variant="subtle"
        color="gray"
        onClick={() => onCopyLink?.(message.id)}
        aria-label="Copy message link"
      >
        <IconLink size={14} />
      </ActionIcon>
      {message.role === "chronote" ? (
        <ActionIcon
          size="md"
          variant="subtle"
          color="gray"
          onClick={() => onCopyResponse?.(message.text)}
          aria-label="Copy response"
        >
          <IconCopy size={14} />
        </ActionIcon>
      ) : null}
      {feedbackEnabled ? (
        <Group gap="xs" className="ask-feedback-actions">
          <ActionIcon
            size="md"
            variant={feedbackState === "up" ? "light" : "subtle"}
            color={feedbackState === "up" ? "teal" : "gray"}
            onClick={() => onFeedbackUp?.(message.id)}
            disabled={feedbackPending}
            aria-label="Mark answer helpful"
          >
            <IconThumbUp size={14} />
          </ActionIcon>
          <ActionIcon
            size="md"
            variant={feedbackState === "down" ? "light" : "subtle"}
            color={feedbackState === "down" ? "red" : "gray"}
            onClick={() => onFeedbackDown?.(message.id)}
            disabled={feedbackPending}
            aria-label="Mark answer needs work"
          >
            <IconThumbDown size={14} />
          </ActionIcon>
        </Group>
      ) : null}
    </Group>
  );
}

export function AskMessageBubble({
  message,
  roleLabels,
  highlighted,
  compact = false,
  showActions = false,
  showFeedback = false,
  linkHandler,
  ...actions
}: AskMessageBubbleProps) {
  if (message.id === "thinking") return <Working>{message.text}</Working>;
  const user = message.role === "user";
  const saved =
    message.id !== "active-run" && !message.id.startsWith("optimistic-");
  const feedbackEnabled = showFeedback && !user && saved;
  const author = user ? roleLabels.user : roleLabels.chronote;
  return (
    <article
      aria-label={author}
      data-testid="ask-message"
      data-role={message.role}
      data-message-id={message.id}
      data-highlighted={highlighted || undefined}
      className={`ask-message-bubble ${styles.message} ${user ? styles.user : styles.answer}`}
    >
      {user ? (
        <Text className={styles.bubble}>{message.text}</Text>
      ) : (
        <MarkdownBody
          content={message.text}
          compact
          linkHandler={linkHandler}
        />
      )}
      {saved && !compact && (
        <div className={styles.meta}>
          <time dateTime={message.createdAt} title={author}>
            {formatTime(message.createdAt)}
          </time>
          {showActions && (
            <AskMessageActions
              {...actions}
              message={message}
              feedbackEnabled={feedbackEnabled}
            />
          )}
        </div>
      )}
    </article>
  );
}

export type { AskMessageBubbleProps };
