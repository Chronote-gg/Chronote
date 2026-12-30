import { createContext, useContext, useState, type ReactNode } from "react";
import { ALL_MEETINGS } from "../../../types/ask";

function useDraftState() {
  const ask = useState("");
  const draft = useState("");
  const [scope, selectScope] = useState<string>(ALL_MEETINGS);
  const [conversationId, setConversationId] = useState<string | null>(null);
  function setScope(next: string) {
    selectScope(next);
    setConversationId(null);
  }
  return {
    ask,
    home: { draft, scope, setScope, conversationId, setConversationId },
  };
}

// Keep unsent text in the signed-in workspace, out of URLs and browser storage.
const Draft = createContext<ReturnType<typeof useDraftState> | null>(null);

export function AskDraftProvider({ children }: { children: ReactNode }) {
  const value = useDraftState();
  return <Draft.Provider value={value}>{children}</Draft.Provider>;
}

function useDrafts() {
  const draft = useContext(Draft);
  if (!draft) throw new Error("Ask requires an active portal workspace");
  return draft;
}

export function useHomeChat() {
  return useDrafts().home;
}

export function useAskDraft(serverId: string, conversationId: string | null) {
  const { home, ask } = useDrafts();
  // Only the expanded Home thread shares its composer with Ask.
  return conversationId &&
    conversationId === home.conversationId &&
    serverId === home.scope
    ? home.draft
    : ask;
}
