import { ALL_MEETINGS } from "../../../types/ask";
import { AskScopePicker } from "../ask/AskScopePicker";
import { askLocation } from "../../utils/askLinks";
import { Link, useNavigate } from "@tanstack/react-router";
import { IconHistory, IconSettings, IconCreditCard } from "@tabler/icons-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useGuildContext, type Guild } from "../../contexts/GuildContext";
import { useAuthNavigationBlocker } from "../../hooks/useAuthNavigationBlocker";
import { QuestionComposer, Working } from "../ask/QuestionComposer";
import { useAskAccess } from "../ask/useAskConversationQueries";
import { useAskReferences } from "../ask/useAskReferences";
import { useAskRequest } from "../ask/useAskRequest";
import styles from "./PortalHome.module.css";

function ServerLinks({
  server,
  scope,
  canAsk,
}: {
  server?: Guild;
  scope: string;
  canAsk: boolean;
}) {
  return (
    <div className={styles.serverLinks}>
      {canAsk && (
        <Link {...askLocation(scope)}>
          <IconHistory size={17} />
          Chat history
        </Link>
      )}
      {server?.canManage && (
        <>
          {scope === ALL_MEETINGS && (
            <span className={styles.managementName}>{server.name}</span>
          )}
          <Link
            to="/portal/server/$serverId/settings"
            params={{ serverId: server.id }}
          >
            <IconSettings size={17} />
            Server settings
          </Link>
          {server.canBrowse !== false && (
            <Link
              to="/portal/server/$serverId/billing"
              params={{ serverId: server.id }}
            >
              <IconCreditCard size={17} />
              Billing
            </Link>
          )}
        </>
      )}
    </div>
  );
}

type ScopeProps = { serverId: string; setScope: (scope: string) => void };

function LiveQuestion({
  serverId,
  setScope,
  agentEnabled,
  draft,
  setDraft,
}: ScopeProps & {
  agentEnabled: boolean;
  draft: string;
  setDraft: (value: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const { mutateAsync, isPending, paneProps, question, recoveredResult } =
    useAskRequest({
      agentEnabled,
      serverId,
      conversationId: null,
      errorMessage: error,
      setErrorMessage: setError,
    });
  const referenceProps = useAskReferences(serverId);
  const current = useRef(false);
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);
  useAuthNavigationBlocker(isPending);
  async function submit(text: string) {
    setError(null);
    setDraft(text);
    try {
      const result = await mutateAsync({ serverId, question: text });
      if (!current.current) return;
      setDraft("");
      await navigate({
        ...askLocation(serverId),
        search: { list: "mine", conversationId: result.conversationId },
      });
    } catch (err) {
      if (current.current)
        setError(
          err instanceof Error ? err.message : "Could not send your question.",
        );
    }
  }
  return (
    <QuestionComposer
      value={isPending ? question || draft : draft}
      onChange={setDraft}
      onSend={submit}
      {...referenceProps}
      pending={isPending}
      onStop={paneProps.onStop}
      placeholder="Ask about a meeting, #channel or @person…"
      scope={
        <AskScopePicker
          value={serverId}
          onChange={setScope}
          disabled={isPending}
        />
      }
    >
      {isPending && (
        <div className={styles.progress}>
          <Working>{paneProps.activity || "Checking meetings"}</Working>
        </div>
      )}
      {paneProps.errorMessage && (
        <div className={styles.error} role="alert">
          {paneProps.errorMessage}
        </div>
      )}
      {recoveredResult && (
        <div className={styles.progress}>
          <Link
            {...askLocation(serverId)}
            search={{
              list: "mine",
              conversationId: recoveredResult.conversationId,
            }}
          >
            Open recovered conversation
          </Link>
        </div>
      )}
    </QuestionComposer>
  );
}

function ServerAccess({
  serverId,
  setScope,
  children,
}: ScopeProps & { children: ReactNode }) {
  return (
    <div className={styles.access}>
      <AskScopePicker value={serverId} onChange={setScope} />
      <div role="status">{children}</div>
    </div>
  );
}

export function PortalQuestion({ server }: { server?: Guild }) {
  const { guilds } = useGuildContext();
  const [scope, setScope] = useState<string>(ALL_MEETINGS);
  const [draft, setDraft] = useState("");
  useAuthNavigationBlocker(Boolean(draft.trim()));
  const selected = guilds.find((guild) => guild.id === scope);
  const { settingsQuery, verifiedServerId, agentEnabled } = useAskAccess({
    guilds,
    selectedGuildId: scope,
  });
  const canAsk = verifiedServerId === scope;
  function unavailable() {
    if (settingsQuery.error)
      return (
        <>
          Couldn’t check Ask access.{" "}
          <button onClick={() => void settingsQuery.refetch()}>
            Try again
          </button>
        </>
      );
    if (!settingsQuery.isFetchedAfterMount) return "Checking access…";
    return "Ask is limited to server managers.";
  }
  return (
    <section aria-label="Ask Chronote" className={styles.ask}>
      {canAsk ? (
        <LiveQuestion
          key={scope}
          serverId={scope}
          setScope={setScope}
          draft={draft}
          setDraft={setDraft}
          agentEnabled={agentEnabled}
        />
      ) : (
        <ServerAccess serverId={scope} setScope={setScope}>
          {unavailable()}
        </ServerAccess>
      )}
      <ServerLinks
        server={scope === ALL_MEETINGS ? server : selected}
        scope={scope}
        canAsk={canAsk}
      />
    </section>
  );
}
