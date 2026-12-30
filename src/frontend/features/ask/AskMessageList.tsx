import { meetingBrowseSearchSchema } from "../../utils/meetingBrowseSearch";
import { Button, Center, ScrollArea, Stack, Text } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import type { MouseEvent, RefObject, ReactNode } from "react";
import { useMemo } from "react";
import type { AskMessage } from "../../../types/ask";
import { ALL_MEETINGS } from "../../../types/ask";
import { type ListMode } from "../../utils/askLinks";
import { PortalLoading } from "../../components/PortalLoading";
import type { useAskConversationQueries } from "./useAskConversationQueries";
import classes from "./AskConversationPane.module.css";
import { AskMessageBubble } from "./AskMessageBubble";
import type { MarkdownLinkHandler } from "../../components/MarkdownBody";
import {
  buildMeetingLinkForLocation,
  parsePortalMeetingLink,
} from "../../utils/portalLinks";

type AskMessageListProps = {
  serverId: string | null;
  emptyContent?: ReactNode;
  threadState?: ReturnType<typeof useAskConversationQueries>["threadState"];
  activity?: string;
  askAccessAllowed: boolean;
  listMode: ListMode;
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
  viewportRef: RefObject<HTMLDivElement | null>;
};

const isPlainLeftClick = (event: MouseEvent<HTMLAnchorElement>) =>
  event.button === 0 &&
  !event.altKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.shiftKey;

const resolvePortalLink = (href: string, serverId: string, origin: string) => {
  const link = parsePortalMeetingLink(href, origin);
  if (!link || (serverId !== ALL_MEETINGS && link.serverId !== serverId))
    return null;
  return link;
};

const resolvePortalHref = (href: string, serverId: string, origin: string) => {
  const link = resolvePortalLink(href, serverId, origin);
  if (!link) return href;
  return buildMeetingLinkForLocation({
    pathname: "/portal/meetings",
    search:
      serverId === ALL_MEETINGS
        ? "?scope=all"
        : `?scope=guild&serverId=${encodeURIComponent(link.serverId)}`,
    meetingServerId: link.serverId,
    meetingId: link.meetingId,
    eventId: link.eventId,
  });
};

const shouldOpenPortalLinkInNewTab = (
  href: string,
  serverId: string,
  origin: string,
) => resolvePortalLink(href, serverId, origin) === null;

const handlePortalLinkClick = (options: {
  href: string;
  event: MouseEvent<HTMLAnchorElement>;
  serverId: string;
  origin: string;
  location: Location;
  navigate: ReturnType<typeof useNavigate>;
}) => {
  if (!isPlainLeftClick(options.event)) return;
  const link = resolvePortalLink(
    options.href,
    options.serverId,
    options.origin,
  );
  if (!link) return;
  options.event.preventDefault();
  options.navigate({
    to: "/portal/meetings",
    search: meetingBrowseSearchSchema.parse({
      scope: options.serverId === ALL_MEETINGS ? "all" : "guild",
      serverId: options.serverId === ALL_MEETINGS ? undefined : link.serverId,
      meetingServerId: link.serverId,
      meetingId: link.meetingId,
      eventId: link.eventId,
    }),
  });
};

const buildPortalLinkHandler = (options: {
  serverId: string;
  origin: string;
  location: Location;
  navigate: ReturnType<typeof useNavigate>;
}): MarkdownLinkHandler => ({
  resolveHref: (href: string) =>
    resolvePortalHref(href, options.serverId, options.origin),
  openInNewTab: (href: string) =>
    shouldOpenPortalLinkInNewTab(href, options.serverId, options.origin),
  onLinkClick: ({ href, event }) =>
    handlePortalLinkClick({
      href,
      event,
      serverId: options.serverId,
      origin: options.origin,
      location: options.location,
      navigate: options.navigate,
    }),
});

function renderEmptyContent(emptyContent: ReactNode, listMode: ListMode) {
  return (
    emptyContent ?? (
      <Center py="lg">
        <Text size="sm" c="dimmed">
          {listMode === "shared"
            ? "Select a shared conversation to view it."
            : "Start by asking about a meeting."}
        </Text>
      </Center>
    )
  );
}

export function useAskLinks(serverId: string | null) {
  const navigate = useNavigate();
  return useMemo<MarkdownLinkHandler | undefined>(() => {
    if (!serverId || typeof window === "undefined") return undefined;
    return buildPortalLinkHandler({
      serverId,
      origin: window.location.origin,
      location: window.location,
      navigate,
    });
  }, [navigate, serverId]);
}

function MessageContent({
  serverId,
  emptyContent,
  threadState,
  activity,
  askAccessAllowed,
  listMode,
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
}: Omit<AskMessageListProps, "viewportRef">) {
  const linkHandler = useAskLinks(serverId);

  if (threadState?.loading)
    return (
      <div data-testid="ask-loading-pane">
        <PortalLoading region="conversation" />
      </div>
    );
  if (threadState?.retryAccess)
    return (
      <Stack align="center" py="lg" gap={6} role="alert">
        <Text size="sm">Couldn’t check Ask access.</Text>
        <Button
          size="compact-sm"
          variant="subtle"
          onClick={threadState.retryAccess}
        >
          Try again
        </Button>
      </Stack>
    );
  if (!askAccessAllowed)
    return (
      <Center py="lg">
        <Text size="sm" c="dimmed">
          {serverId === ALL_MEETINGS
            ? "Ask is unavailable."
            : "Ask is limited to server managers."}
        </Text>
      </Center>
    );
  if (listMode === "shared" && !sharingEnabled)
    return (
      <Center py="lg">
        <Text size="sm" c="dimmed">
          Sharing is disabled for this server.
        </Text>
      </Center>
    );
  if (conversationError)
    return (
      <Stack align="center" py="lg" gap={6} role="alert">
        <Text size="sm" c="dimmed">
          Conversation unavailable.
        </Text>
        {threadState && (
          <Button
            size="compact-sm"
            variant="subtle"
            onClick={threadState.retryThread}
          >
            Retry conversation
          </Button>
        )}
      </Stack>
    );
  if (!displayMessages.length)
    return renderEmptyContent(emptyContent, listMode);
  return displayMessages.map((message) => (
    <AskMessageBubble
      key={message.id}
      message={
        message.id === "thinking" && activity
          ? { ...message, text: activity }
          : message
      }
      roleLabels={{ user: "You", chronote: "Chronote" }}
      highlighted={highlightedMessageId === message.id}
      showActions
      showFeedback={showFeedback}
      feedbackState={feedbackState ? feedbackState(message.id) : null}
      feedbackPending={feedbackPending}
      onFeedbackUp={onFeedbackUp}
      onFeedbackDown={onFeedbackDown}
      linkHandler={linkHandler}
      onCopyLink={onCopyLink}
      onCopyResponse={onCopyResponse}
    />
  ));
}

export function AskMessageList({ viewportRef, ...props }: AskMessageListProps) {
  return (
    <ScrollArea
      style={{ flex: 1, minHeight: 0 }}
      viewportRef={viewportRef}
      type="hover"
      scrollbarSize={10}
      data-visual-scroll
      data-testid="ask-messages"
      viewportProps={{ role: "log", "aria-label": "Messages" }}
    >
      <Stack className={classes.messages} gap="md">
        <MessageContent {...props} />
      </Stack>
    </ScrollArea>
  );
}

export type { AskMessageListProps };
