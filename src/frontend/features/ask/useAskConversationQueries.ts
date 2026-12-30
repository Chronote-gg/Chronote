import { useDisclosure } from "@mantine/hooks";
import { useMemo, useState } from "react";
import { useGuildContext, type Guild } from "../../contexts/GuildContext";
import { ALL_MEETINGS } from "../../../types/ask";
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
  history: ReturnType<typeof useAskHistory>;
  listMode: ListMode;
  activeId: string | null;
};

type ReadState = {
  isFetchedAfterMount: boolean;
  isFetching: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
};

function awaitingAccess(
  settings: ReadState,
  serverId: string | null,
  missingGuild: boolean,
) {
  if (settings.error) return false;
  return (
    !settings.isFetchedAfterMount || (serverId !== ALL_MEETINGS && missingGuild)
  );
}

export function useAskAccess({
  selectedGuildId,
  guilds,
}: Pick<AskQueryOptions, "selectedGuildId" | "guilds">) {
  const { loading } = useGuildContext();
  const selectedGuild = guilds.find((guild) => guild.id === selectedGuildId);

  const settingsQuery = trpc.ask.settings.useQuery(
    { serverId: selectedGuildId ?? "" },
    { enabled: Boolean(selectedGuildId), ...refreshAccess },
  );
  const { agentEnabled, searchEnabled } = resolveAskCapabilities(
    settingsQuery.data,
  );
  const askMembersEnabled = settingsQuery.data?.askMembersEnabled ?? true;
  const askSharingPolicy =
    selectedGuildId === ALL_MEETINGS
      ? "off"
      : (settingsQuery.data?.askSharingPolicy ?? "server");
  const sharingEnabled = askSharingPolicy !== "off";
  const publicSharingEnabled = askSharingPolicy === "public";
  const accessLoading = awaitingAccess(
    settingsQuery,
    selectedGuildId,
    loading && !selectedGuild,
  );
  const askAccessAllowed =
    !accessLoading &&
    settingsQuery.isSuccess &&
    selectedGuild?.canBrowse !== false &&
    (selectedGuild?.canManage || askMembersEnabled);

  return {
    settingsQuery,
    accessLoading,
    agentEnabled,
    searchEnabled,
    sharingEnabled,
    publicSharingEnabled,
    askAccessAllowed,
    verifiedServerId: askAccessAllowed ? selectedGuildId : null,
  };
}

function authorizedData<T>(
  enabled: boolean,
  query: { isFetchedAfterMount: boolean; error: unknown; data: T },
) {
  if (!enabled || query.error || !query.isFetchedAfterMount) return undefined;
  return query.data;
}

export function useAskHistory(serverId: string, chatScope: string) {
  const { guilds } = useGuildContext();
  const allHistory = serverId === ALL_MEETINGS;
  const labels = useMemo(() => {
    if (!allHistory) return null;
    const names = new Map(guilds.map((guild) => [guild.id, guild.name]));
    names.set(ALL_MEETINGS, "All meetings");
    return names;
  }, [allHistory, guilds]);
  const replyServer =
    chatScope === serverId
      ? undefined
      : (labels?.get(chatScope) ?? "this server");
  const drawer = useDisclosure(false);
  const [query, setQuery] = useState("");
  const listQuery = trpc.ask.listConversations.useQuery(
    { serverId },
    refreshAccess,
  );
  return {
    serverId,
    allHistory,
    listQuery,
    drawer,
    query,
    setQuery,
    labels,
    replyServer,
  };
}

function threadReadState(
  access: ReturnType<typeof useAskAccess>,
  thread: ReadState,
) {
  return {
    loading:
      access.accessLoading ||
      (thread.isFetching && !thread.isFetchedAfterMount),
    retryAccess: access.settingsQuery.error
      ? () => void access.settingsQuery.refetch()
      : undefined,
    retryThread: () => void thread.refetch(),
  };
}

export function useAskConversationQueries(options: AskQueryOptions) {
  const { selectedGuildId, activeId, listMode, history } = options;
  const { listQuery } = history;
  const access = useAskAccess(options);
  const serverId = selectedGuildId ?? "";
  const conversationId = activeId ?? "";
  const canList = Boolean(access.verifiedServerId);
  const canListShared =
    canList && access.sharingEnabled && listMode === "shared";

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
    authorizedData(history.allHistory || canList, listQuery)?.conversations ??
    [];
  const sharedConversations =
    authorizedData(canListShared, sharedListQuery)?.conversations ?? [];
  const listState = resolveListState({
    listMode,
    listQuery,
    sharedListQuery,
    conversationQuery,
    sharedConversationQuery,
  });

  const { thread, list } =
    listMode === "shared"
      ? { thread: sharedConversationQuery, list: sharedListQuery }
      : { thread: conversationQuery, list: listQuery };
  return {
    ...access,
    retryHistory: () => void list.refetch(),
    threadState: threadReadState(access, thread),
    referenceServerId: listMode === "mine" ? access.verifiedServerId : null,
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
