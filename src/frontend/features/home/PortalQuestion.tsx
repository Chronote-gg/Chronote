import { ALL_MEETINGS } from "../../../types/ask";
import { AskScopePicker } from "../ask/AskScopePicker";
import { askLocation } from "../../utils/askLinks";
import { Link } from "@tanstack/react-router";
import { IconHistory, IconSettings, IconCreditCard } from "@tabler/icons-react";
import { useState, type ReactNode } from "react";
import { useGuildContext, type Guild } from "../../contexts/GuildContext";
import { useAuthNavigationBlocker } from "../../hooks/useAuthNavigationBlocker";
import { useAskDraft } from "../ask/AskDraft";
import { PortalLoading } from "../../components/PortalLoading";
import { QuickChat } from "./QuickChat";
import { useAskAccess } from "../ask/useAskConversationQueries";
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
  const [draft, setDraft] = useAskDraft();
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
    return "Ask is limited to server managers.";
  }
  return (
    <section aria-label="Ask Chronote" className={styles.ask}>
      {!settingsQuery.isFetchedAfterMount && !settingsQuery.error ? (
        <div className={styles.pendingComposer}>
          <PortalLoading region="composer" />
          <AskScopePicker value={scope} onChange={setScope} />
        </div>
      ) : canAsk ? (
        <QuickChat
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
