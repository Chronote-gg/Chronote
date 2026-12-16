import type { Guild } from "../../contexts/GuildContext";
import { trpc } from "../../services/trpc";
import type { ListMode } from "../../utils/askLinks";
import { resolveListState } from "./askPageState";
import { resolveAskCapabilities } from "./useAskRequest";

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
    { enabled: Boolean(selectedGuildId) },
  );
  const { agentEnabled, searchEnabled } = resolveAskCapabilities(
    settingsQuery.data,
  );
  const askMembersEnabled = settingsQuery.data?.askMembersEnabled ?? true;
  const askSharingPolicy = settingsQuery.data?.askSharingPolicy ?? "server";
  const sharingEnabled = askSharingPolicy !== "off";
  const publicSharingEnabled = askSharingPolicy === "public";
  const askAccessAllowed = canManage || askMembersEnabled;

  return {
    settingsQuery,
    agentEnabled,
    searchEnabled,
    sharingEnabled,
    publicSharingEnabled,
    askAccessAllowed,
  };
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
    { enabled: canList, staleTime: 30_000 },
  );
  const sharedListQuery = trpc.ask.listSharedConversations.useQuery(
    { serverId },
    { enabled: canListShared, staleTime: 30_000 },
  );
  const conversationQuery = trpc.ask.getConversation.useQuery(
    { serverId, conversationId },
    {
      enabled: canList && Boolean(activeId) && listMode !== "shared",
      staleTime: 30_000,
      placeholderData: (prev) =>
        prev?.conversation?.id === activeId ? prev : undefined,
    },
  );
  const sharedConversationQuery = trpc.ask.getSharedConversation.useQuery(
    { serverId, conversationId },
    {
      enabled: canListShared && Boolean(activeId),
      staleTime: 30_000,
      placeholderData: (prev) =>
        prev?.conversation?.id === activeId ? prev : undefined,
    },
  );
  const mineConversations = listQuery.data?.conversations ?? [];
  const sharedConversations = sharedListQuery.data?.conversations ?? [];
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
    conversationQuery,
    sharedConversationQuery,
  };
}
