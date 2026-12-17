import type { Guild } from "../../contexts/GuildContext";
import { trpc } from "../../services/trpc";
import type { ListMode } from "../../utils/askLinks";
import { resolveListState } from "./askPageState";
import { resolveAskCapabilities } from "./useAskRequest";

export const refreshAccess = {
  gcTime: 0,
  staleTime: 0,
  retry: false,
  refetchOnMount: "always",
  refetchOnWindowFocus: "always",
  refetchInterval: 60_000,
} as const;
type AskQueryOptions = {
  selectedGuildId: string | null;
  guilds: Guild[];
  listMode: ListMode;
  activeId: string | null;
};

function useAskAccess({
  selectedGuildId,
  guilds,
}: Pick<AskQueryOptions, "selectedGuildId" | "guilds">) {
  const selectedGuild = selectedGuildId
    ? (guilds.find((guild) => guild.id === selectedGuildId) ?? null)
    : null;
  const canManage = selectedGuild?.canManage ?? false;

  const settingsQuery = trpc.ask.settings.useQuery(
    { serverId: selectedGuildId ?? "" },
    { enabled: Boolean(selectedGuildId), ...refreshAccess },
  );
  const { agentEnabled, searchEnabled } = resolveAskCapabilities(
    settingsQuery.data,
  );
  const askMembersEnabled = settingsQuery.data?.askMembersEnabled ?? true;
  const askSharingPolicy = settingsQuery.data?.askSharingPolicy ?? "server";
  const sharingEnabled = askSharingPolicy !== "off";
  const publicSharingEnabled = askSharingPolicy === "public";
  const askAccessAllowed =
    !settingsQuery.error &&
    selectedGuild?.canBrowse !== false &&
    (canManage || askMembersEnabled);

  return {
    settingsQuery,
    agentEnabled,
    searchEnabled,
    sharingEnabled,
    publicSharingEnabled,
    askAccessAllowed,
  };
}

function authorizedData<T>(
  enabled: boolean,
  query: { isFetchedAfterMount: boolean; error: unknown; data: T },
) {
  if (!enabled || query.error || !query.isFetchedAfterMount) return undefined;
  return query.data;
}

export function useAskConversationQueries(options: AskQueryOptions) {
  const { selectedGuildId, activeId, listMode } = options;
  const access = useAskAccess(options);
  const serverId = selectedGuildId ?? "";
  const conversationId = activeId ?? "";
  const canList = Boolean(selectedGuildId && access.askAccessAllowed);
  const canListShared =
    canList && access.sharingEnabled && listMode === "shared";

  const listQuery = trpc.ask.listConversations.useQuery(
    { serverId },
    { enabled: canList, ...refreshAccess },
  );
  const sharedListQuery = trpc.ask.listSharedConversations.useQuery(
    { serverId },
    { enabled: canListShared, ...refreshAccess },
  );
  const conversationQuery = trpc.ask.getConversation.useQuery(
    { serverId, conversationId },
    {
      enabled: canList && Boolean(activeId) && listMode !== "shared",
      ...refreshAccess,
    },
  );
  const sharedConversationQuery = trpc.ask.getSharedConversation.useQuery(
    { serverId, conversationId },
    {
      enabled: canListShared && Boolean(activeId),
      ...refreshAccess,
    },
  );
  const mineConversations =
    authorizedData(canList, listQuery)?.conversations ?? [];
  const sharedConversations =
    authorizedData(canListShared, sharedListQuery)?.conversations ?? [];
  const listState = resolveListState({
    listMode,
    listQuery,
    sharedListQuery,
    conversationQuery,
    sharedConversationQuery,
  });

  return {
    ...access,
    mineConversations,
    sharedConversations,
    listState,
    conversationData: authorizedData(canList, conversationQuery),
    sharedConversationData: authorizedData(
      canListShared,
      sharedConversationQuery,
    ),
  };
}
