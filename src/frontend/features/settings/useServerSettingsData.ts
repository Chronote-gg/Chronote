import { useState } from "react";
import { trpc } from "../../services/trpc";
import { useServerSettingsTarget } from "./LinkedAutoRecordRule";

export function useServerSettingsData(serverId?: string) {
  const { selectedGuildId, guildLoading } = useServerSettingsTarget(serverId);
  const trpcUtils = trpc.useUtils();
  const input = { serverId: selectedGuildId ?? "" };
  const enabled = Boolean(selectedGuildId) && !guildLoading;
  const channelReadersQuery = trpc.serverAccess.channels.useQuery(input, {
    enabled,
    retry: false,
  });
  const rulesQuery = trpc.autorecord.list.useQuery(input, { enabled });
  const channelsQuery = trpc.servers.channels.useQuery(input, { enabled });
  const configQuery = trpc.config.server.useQuery(input, { enabled });
  const channelContextsQuery = trpc.channelContexts.list.useQuery(input, {
    enabled,
  });
  const dictionaryQuery = trpc.dictionary.list.useQuery(input, { enabled });
  const notionStatusQuery = trpc.notion.automationStatus.useQuery(input, {
    enabled,
  });
  const [notionDestinationSearch, setNotionDestinationSearch] = useState<
    string | null
  >(null);
  const notionDestinationQuery = trpc.notion.destinationPages.useQuery(
    { ...input, query: notionDestinationSearch ?? "" },
    { enabled: enabled && notionDestinationSearch !== null },
  );

  const addRuleMutation = trpc.autorecord.add.useMutation();
  const removeRuleMutation = trpc.autorecord.remove.useMutation();
  const setServerConfigMutation = trpc.config.setServerOverride.useMutation();
  const clearServerConfigMutation =
    trpc.config.clearServerOverride.useMutation();
  const setChannelContextMutation = trpc.channelContexts.set.useMutation();
  const clearChannelContextMutation = trpc.channelContexts.clear.useMutation();
  const dictionaryUpsertMutation = trpc.dictionary.upsert.useMutation();
  const dictionaryRemoveMutation = trpc.dictionary.remove.useMutation();
  const dictionaryClearMutation = trpc.dictionary.clear.useMutation();
  const [dictionaryTeachingOpen, setDictionaryTeachingOpen] = useState(false);
  const saveNotionAutomationMutation =
    trpc.notion.saveAutomationConfig.useMutation();
  const disableNotionAutomationMutation =
    trpc.notion.disableAutomation.useMutation();
  const serviceAccountsQuery = trpc.serviceAccounts.list.useQuery(
    { guildId: input.serverId },
    { enabled },
  );
  const createServiceAccountMutation =
    trpc.serviceAccounts.create.useMutation();
  const revokeServiceAccountMutation =
    trpc.serviceAccounts.revoke.useMutation();

  const settingsInitialLoading =
    guildLoading ||
    !selectedGuildId ||
    rulesQuery.isLoading ||
    channelsQuery.isLoading ||
    configQuery.isLoading ||
    channelContextsQuery.isLoading ||
    dictionaryQuery.isLoading;

  const searchNotionDestinations = (query: string) => {
    const next = query.trim();
    setNotionDestinationSearch(next);
    if (notionDestinationSearch === next) {
      void notionDestinationQuery.refetch();
    }
  };

  const target = { selectedGuildId, trpcUtils };
  return {
    settingsInitialLoading,
    channels: {
      ...target,
      rulesQuery,
      channelReadersQuery,
      channelsQuery,
      configQuery,
      channelContextsQuery,
      addRuleMutation,
      removeRuleMutation,
      setChannelContextMutation,
      clearChannelContextMutation,
    },
    config: {
      ...target,
      configQuery,
      channelsQuery,
      setServerConfigMutation,
      clearServerConfigMutation,
    },
    dictionary: {
      ...target,
      dictionaryQuery,
      dictionaryUpsertMutation,
      dictionaryRemoveMutation,
      dictionaryClearMutation,
      dictionaryTeachingOpen,
      setDictionaryTeachingOpen,
    },
    notion: {
      ...target,
      notionStatusQuery,
      notionDestinationQuery,
      searchNotionDestinations,
      saveNotionAutomationMutation,
      disableNotionAutomationMutation,
    },
    serviceAccounts: {
      ...target,
      serviceAccountsQuery,
      createServiceAccountMutation,
      revokeServiceAccountMutation,
    },
  };
}

export type ServerSettingsData = ReturnType<typeof useServerSettingsData>;
