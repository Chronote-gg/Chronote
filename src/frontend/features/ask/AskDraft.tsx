import {
  createContext,
  useContext,
  useState,
  type ReactNode,
  type Dispatch,
  type SetStateAction,
} from "react";

// Keep unsent text while browsing the portal without storing it in URLs or browser storage.
const Draft = createContext<[string, Dispatch<SetStateAction<string>>] | null>(
  null,
);

export function AskDraftProvider({ children }: { children: ReactNode }) {
  const value = useState("");
  return <Draft.Provider value={value}>{children}</Draft.Provider>;
}

export function useAskDraft() {
  const draft = useContext(Draft);
  if (!draft) throw new Error("Ask requires an active portal workspace");
  return draft;
}
