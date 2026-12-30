import { useEffect, type Dispatch, type SetStateAction } from "react";
import { useAuth } from "../../contexts/AuthContext";
import { trpc } from "../../services/trpc";
import { useAskRun } from "./useAskRun";
export function resolveAskCapabilities(
  settings:
    { agentEnabled?: boolean; searchEnabled?: boolean } | null | undefined,
) {
  return {
    agentEnabled: settings?.agentEnabled ?? false,
    searchEnabled: settings?.searchEnabled ?? false,
  };
}
function describeHistory(agentEnabled: boolean, server?: string) {
  if (server)
    return agentEnabled
      ? `Searches ${server} only.`
      : `Uses recent meetings in ${server} only.`;
  return undefined;
}

export function useAskRequest({
  agentEnabled,
  surface,
  replyServer,
  serverId,
  conversationId,
  errorMessage,
  setErrorMessage,
  setDraft,
}: {
  agentEnabled: boolean;
  surface?: "home" | "ask";
  replyServer?: string;
  serverId: string | null;
  conversationId: string | null;
  errorMessage: string | null;
  setErrorMessage: (message: string) => void;
  setDraft: Dispatch<SetStateAction<string>>;
}) {
  const { user } = useAuth();
  const runMutation = useAskRun(
    {
      userId: user?.id ?? null,
      surface,
      serverId: agentEnabled ? serverId : null,
      conversationId: agentEnabled ? conversationId : null,
    },
    () =>
      setErrorMessage("Couldn’t confirm the stop. Check your chat history."),
  );
  const legacyAskMutation = trpc.ask.ask.useMutation();
  const askMutation = agentEnabled
    ? runMutation
    : {
        ...runMutation,
        mutateAsync: legacyAskMutation.mutateAsync,
        isPending: legacyAskMutation.isPending,
        text: "",
        question: "",
        activity: undefined,
        recoveredResult: null,
        recoveryError: null,
      };
  const { question, recoveryError } = askMutation;
  useEffect(() => {
    if (recoveryError && question) setDraft((draft) => draft || question);
  }, [question, recoveryError, setDraft]);
  const paneProps = {
    historyDescription: describeHistory(agentEnabled, replyServer),
    errorMessage: errorMessage ?? askMutation.recoveryError,
    activity: askMutation.isPending ? askMutation.activity : undefined,
    onStop:
      agentEnabled && askMutation.canStop
        ? () => {
            void askMutation
              .stop()
              .catch(() =>
                setErrorMessage("Stop could not be confirmed. Try Stop again."),
              );
          }
        : undefined,
  };
  return { ...askMutation, paneProps };
}
