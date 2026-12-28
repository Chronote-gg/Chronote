import { Box, Button, Drawer, Grid, Group, Stack, Title } from "@mantine/core";
import type { ReactNode } from "react";
import { type useDisclosure, useMediaQuery } from "@mantine/hooks";
import shell from "../../layouts/PortalShell.module.css";
import { ConversationListPanel } from "./ConversationListPanel";
import type { AskSharedConversation } from "../../../types/ask";
import type { AskHistoryRow } from "./askPageState";
import type { ListMode } from "../../utils/askLinks";
import { AskArchiveModal, type AskArchiveModalProps } from "./AskArchiveModal";
import {
  AskConversationPane,
  type AskConversationPaneProps,
} from "./AskConversationPane";
import { AskShareModal, type AskShareModalProps } from "./AskShareModal";

type AskPageLayoutProps = {
  drawer: ReturnType<typeof useDisclosure>;
  scopePicker: ReactNode;
  shareModalProps: AskShareModalProps;
  archiveModalProps: AskArchiveModalProps;
  listMode: ListMode;
  query: string;
  onQueryChange: (value: string) => void;
  mineConversations: AskHistoryRow[];
  archivedConversations: AskHistoryRow[];
  sharedConversations: AskSharedConversation[];
  listBusy: boolean;
  listError: unknown;
  activeId: string | null;
  onNewConversation: () => void;
  onNavigateConversation: (
    conversationId: string | null,
    mode: ListMode,
    serverId?: string,
  ) => void;
  onListModeChange: (mode: ListMode) => void;
  sharingEnabled: boolean;
  askAccessAllowed: boolean;
  conversationPaneProps: AskConversationPaneProps;
};

export function AskPageLayout({
  drawer: [chatsOpened, chats],
  scopePicker,
  shareModalProps,
  archiveModalProps,
  listMode,
  query,
  onQueryChange,
  mineConversations,
  archivedConversations,
  sharedConversations,
  listBusy,
  listError,
  activeId,
  onNewConversation,
  onNavigateConversation,
  onListModeChange,
  sharingEnabled,
  askAccessAllowed,
  conversationPaneProps,
}: AskPageLayoutProps) {
  const desktop = useMediaQuery("(min-width: 62em)");
  const conversationList = (
    <ConversationListPanel
      drawer={!desktop}
      listMode={listMode}
      onListModeChange={onListModeChange}
      query={query}
      onQueryChange={onQueryChange}
      mineConversations={mineConversations}
      archivedConversations={archivedConversations}
      sharedConversations={sharedConversations}
      listBusy={listBusy}
      listError={listError}
      activeId={activeId}
      activeServerId={conversationPaneProps.selectedGuildId}
      onNewConversation={() => {
        chats.close();
        onNewConversation();
      }}
      navigateToConversation={(id, mode, serverId) => {
        chats.close();
        onNavigateConversation(id, mode, serverId);
      }}
      sharingEnabled={sharingEnabled}
      askAccessAllowed={askAccessAllowed}
    />
  );
  return (
    <Stack
      gap="md"
      style={{ flex: 1, minHeight: 0, overflow: "hidden" }}
      data-testid="ask-page"
    >
      <Group gap="sm" wrap="nowrap">
        <Title order={1} size="h2">
          Ask
        </Title>
        <Box flex={1} miw={0}>
          {scopePicker}
        </Box>
        {!desktop && (
          <Button variant="light" size="xs" onClick={chats.open}>
            Chats
          </Button>
        )}
      </Group>

      <AskShareModal {...shareModalProps} />
      <AskArchiveModal {...archiveModalProps} />
      {!desktop && (
        <Drawer.Root opened={chatsOpened} onClose={chats.close} padding={0}>
          <Drawer.Overlay />
          <Drawer.Content
            className={shell.workspace}
            data-brand="chronote"
            c="var(--mantine-color-text)"
          >
            {conversationList}
          </Drawer.Content>
        </Drawer.Root>
      )}

      <div
        style={{
          position: "relative",
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
        }}
      >
        <Grid
          gap="lg"
          style={{ flex: 1, minHeight: 0, height: "100%" }}
          align="stretch"
          styles={{ inner: { height: "100%" } }}
        >
          {desktop ? (
            <Grid.Col span={4} style={{ height: "100%" }}>
              {conversationList}
            </Grid.Col>
          ) : null}
          <Grid.Col
            span={{ base: 12, md: 8 }}
            style={{
              display: "flex",
              minHeight: 0,
              height: "100%",
              maxHeight: "100%",
            }}
          >
            <AskConversationPane {...conversationPaneProps} />
          </Grid.Col>
        </Grid>
      </div>
    </Stack>
  );
}

export type { AskPageLayoutProps };
