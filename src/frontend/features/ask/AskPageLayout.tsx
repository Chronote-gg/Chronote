import { Button, Drawer, VisuallyHidden } from "@mantine/core";
import { IconHistory } from "@tabler/icons-react";
import classes from "./AskConversationPane.module.css";
import type { ReactNode } from "react";
import { type useDisclosure, useMediaQuery } from "@mantine/hooks";
import shell from "../../layouts/PortalShell.module.css";
import {
  ConversationListPanel,
  type ConversationListPanelProps,
} from "./ConversationListPanel";
import { AskArchiveModal, type AskArchiveModalProps } from "./AskArchiveModal";
import {
  AskConversationPane,
  type AskConversationPaneProps,
} from "./AskConversationPane";
import { AskShareModal, type AskShareModalProps } from "./AskShareModal";

type AskPageLayoutProps = Omit<
  ConversationListPanelProps,
  "drawer" | "activeServerId" | "navigateToConversation"
> & {
  drawer: ReturnType<typeof useDisclosure>;
  scopePicker: ReactNode;
  shareModalProps: AskShareModalProps;
  archiveModalProps: AskArchiveModalProps;
  onNavigateConversation: ConversationListPanelProps["navigateToConversation"];
  conversationPaneProps: AskConversationPaneProps;
};

export function AskPageLayout({
  drawer: [chatsOpened, chats],
  scopePicker,
  shareModalProps,
  archiveModalProps,
  onNewConversation,
  onNavigateConversation,
  conversationPaneProps,
  ...listProps
}: AskPageLayoutProps) {
  const desktop = useMediaQuery("(min-width: 62em)");
  const conversationList = (
    <ConversationListPanel
      drawer={!desktop}
      {...listProps}
      activeServerId={conversationPaneProps.selectedGuildId}
      onNewConversation={() => {
        chats.close();
        onNewConversation();
      }}
      navigateToConversation={(id, mode, serverId) => {
        chats.close();
        onNavigateConversation(id, mode, serverId);
      }}
    />
  );
  return (
    <div className={classes.page} data-testid="ask-page">
      <VisuallyHidden component="h1">Ask</VisuallyHidden>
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

      {desktop && conversationList}
      <AskConversationPane
        {...conversationPaneProps}
        scopePicker={scopePicker}
        historyButton={
          !desktop && (
            <Button
              variant="subtle"
              size="compact-sm"
              leftSection={<IconHistory size={16} />}
              onClick={chats.open}
            >
              Chats
            </Button>
          )
        }
      />
    </div>
  );
}

export type { AskPageLayoutProps };
