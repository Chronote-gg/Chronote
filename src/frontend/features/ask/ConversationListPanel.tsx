import {
  UnstyledButton,
  Badge,
  Button,
  CloseButton,
  Drawer,
  Group,
  ScrollArea,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { useRef } from "react";
import { IconPlus, IconSearch, IconUsers } from "@tabler/icons-react";
import Surface from "../../components/Surface";
import type {
  AskConversation,
  AskSharedConversation,
} from "../../../types/ask";
import {
  formatUpdated,
  resolveListMode,
  type ListMode,
} from "../../utils/askLinks";
import { uiColors, uiSpacing } from "../../uiTokens";
import type { AskHistoryRow } from "./askPageState";
import classes from "./ConversationListPanel.module.css";

type ConversationListPanelProps = {
  drawer?: boolean;
  listMode: ListMode;
  onListModeChange: (mode: ListMode) => void;
  query: string;
  onQueryChange: (value: string) => void;
  mineConversations: AskHistoryRow[];
  archivedConversations: AskHistoryRow[];
  sharedConversations: AskSharedConversation[];
  listBusy: boolean;
  listError: unknown;
  activeId: string | null;
  activeServerId: string | null;
  onNewConversation: () => void;
  navigateToConversation: (
    conversationId: string | null,
    mode: ListMode,
    serverId?: string,
  ) => void;
  sharingEnabled: boolean;
  askAccessAllowed: boolean;
};

function renderConversationSharing(
  conv: AskConversation | AskSharedConversation,
  listMode: ListMode,
) {
  if (listMode === "shared") {
    const ownerTag = "ownerTag" in conv ? conv.ownerTag : undefined;
    return (
      <Group gap="xs" align="center">
        <IconUsers size={14} color={uiColors.linkAccent} />
        <Text size="xs" c="dimmed">
          {ownerTag ?? "Unknown member"}
        </Text>
      </Group>
    );
  }
  if (listMode !== "mine" || !("id" in conv)) return null;
  const displayVisibility = conv.visibility ?? "private";
  if (displayVisibility === "private") return null;
  return (
    <Badge
      size="xs"
      variant="light"
      color={displayVisibility === "public" ? "teal" : "cyan"}
    >
      {displayVisibility === "public" ? "Public" : "Shared"}
    </Badge>
  );
}

function renderEmptyConversationList(
  listMode: ListMode,
  sharingEnabled: boolean,
  filtering: boolean,
) {
  if (filtering) {
    return (
      <Text size="sm" c="dimmed" ta="center" py="md" role="status">
        No matching chats.
      </Text>
    );
  }
  const emptyTone = listMode === "archived" ? "default" : "soft";
  return (
    <Surface p="lg" tone={emptyTone} style={{ textAlign: "center" }}>
      <Stack gap={4}>
        <Text size="sm" c="dimmed">
          {listMode === "shared"
            ? "No shared conversations yet."
            : listMode === "archived"
              ? "No archived conversations yet."
              : "Start by asking about a meeting."}
        </Text>
        {listMode === "shared" ? (
          <Text size="xs" c="dimmed">
            Sharing is {sharingEnabled ? "available" : "disabled"}.
          </Text>
        ) : null}
      </Stack>
    </Surface>
  );
}

function renderConversationList({
  listMode,
  query,
  mineConversations,
  archivedConversations,
  sharedConversations,
  listBusy,
  listError,
  sharingEnabled,
  activeId,
  activeServerId,
  navigateToConversation,
}: ConversationListPanelProps) {
  if (listError) {
    return (
      <Surface p="sm" tone="soft">
        <Text size="sm" c="red">
          Unable to load conversations.
        </Text>
      </Surface>
    );
  }
  const listItems =
    listMode === "shared"
      ? sharedConversations
      : listMode === "archived"
        ? archivedConversations
        : mineConversations;

  if (listBusy && listItems.length === 0) {
    return (
      <Surface
        p="lg"
        tone="soft"
        style={{ textAlign: "center" }}
        data-testid="ask-list-loading"
      >
        <Text size="sm" c="dimmed">
          Loading conversations...
        </Text>
      </Surface>
    );
  }
  if (listItems.length === 0) {
    return renderEmptyConversationList(
      listMode,
      sharingEnabled,
      Boolean(query.trim()),
    );
  }

  return listItems.map((conv) => {
    const convId = "conversationId" in conv ? conv.conversationId : conv.id;
    const serverId = "serverId" in conv ? conv.serverId : activeServerId;
    const isActive = convId === activeId && serverId === activeServerId;
    return (
      <UnstyledButton
        key={JSON.stringify([serverId, convId])}
        className={classes.row}
        aria-current={isActive || undefined}
        data-testid="ask-conversation-item"
        data-conversation-id={convId}
        onClick={() =>
          navigateToConversation(convId, listMode, serverId ?? undefined)
        }
      >
        <Text
          span
          fw={600}
          size="sm"
          lineClamp={2}
          className={classes.title}
          title={conv.title}
        >
          {conv.title}
        </Text>
        {conv.summary && (
          <Text span size="sm" c="dimmed" truncate className={classes.preview}>
            {conv.summary}
          </Text>
        )}
        <span className={classes.meta}>
          {"sourceLabel" in conv && conv.sourceLabel && (
            <Text span size="xs" truncate title={conv.sourceLabel}>
              {conv.sourceLabel}
            </Text>
          )}
          {renderConversationSharing(conv, listMode)}
          {listMode === "archived" || conv.archivedAt ? (
            <Badge size="xs" variant="light" color="gray">
              Archived
            </Badge>
          ) : null}
          <Text span size="xs" c="dimmed" className={classes.date}>
            {formatUpdated(conv.updatedAt)}
          </Text>
        </span>
      </UnstyledButton>
    );
  });
}

export function ConversationListPanel(props: ConversationListPanelProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const {
    listMode,
    onListModeChange,
    query,
    onQueryChange,
    onNewConversation,
    sharingEnabled,
    askAccessAllowed,
  } = props;

  return (
    <Surface
      p="md"
      withBorder={!props.drawer}
      radius={props.drawer ? 0 : undefined}
      style={{
        position: "relative",
        height: props.drawer ? "100dvh" : "100%",
        maxHeight: "100%",
      }}
    >
      <Stack gap="md" style={{ height: "100%", maxHeight: "100%" }}>
        <Group align="center" gap="sm" wrap={props.drawer ? "nowrap" : "wrap"}>
          {props.drawer ? (
            <Drawer.Title fw={600} flex={1}>
              Chats
            </Drawer.Title>
          ) : (
            <Text fw={600} flex={1}>
              Conversations
            </Text>
          )}
          <Button
            size="xs"
            leftSection={<IconPlus size={14} />}
            onClick={onNewConversation}
            disabled={!askAccessAllowed}
            data-testid="ask-new"
          >
            New chat
          </Button>
          {props.drawer && <Drawer.CloseButton aria-label="Close chats" />}
        </Group>
        <SegmentedControl
          fullWidth
          value={listMode}
          onChange={(value) => onListModeChange(resolveListMode(value))}
          data-testid="ask-list-mode"
          data={[
            { label: "My chats", value: "mine" },
            ...(sharingEnabled ? [{ label: "Shared", value: "shared" }] : []),
            { label: "Archived", value: "archived" },
          ]}
        />
        <TextInput
          ref={searchRef}
          aria-label="Search chats"
          placeholder="Search chats"
          leftSection={<IconSearch size={14} />}
          rightSection={
            query ? (
              <CloseButton
                aria-label="Clear search"
                onClick={() => {
                  onQueryChange("");
                  searchRef.current?.focus();
                }}
              />
            ) : null
          }
          value={query}
          onChange={(event) => onQueryChange(event.currentTarget.value)}
          data-testid="ask-search"
        />
        <ScrollArea
          style={{ flex: 1, minHeight: 0 }}
          offsetScrollbars
          type="always"
          scrollbarSize={10}
          data-visual-scroll
          data-testid="ask-list"
          styles={{
            viewport: {
              paddingRight: `var(--mantine-spacing-${uiSpacing.scrollAreaGutter})`,
            },
          }}
        >
          <Stack gap={4}>{renderConversationList(props)}</Stack>
        </ScrollArea>
      </Stack>
    </Surface>
  );
}
