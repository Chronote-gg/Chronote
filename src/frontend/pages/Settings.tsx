import { useParams, useSearch } from "@tanstack/react-router";
import { ServerAccessPanel } from "../features/meetingAccess/ServerAccessPanel";
import { useMemo } from "react";
import { Center, Loader, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { LinkedAutoRecordRule } from "../features/settings/LinkedAutoRecordRule";
import PageHeader from "../components/PageHeader";
import Surface from "../components/Surface";
import { connectNotion } from "../services/connectNotion";
import { TTS_VOICE_OPTIONS } from "../../utils/ttsVoices";
import {
  DEFAULT_DICTIONARY_BUDGETS,
  type DictionaryBudgets,
  resolveDictionaryBudgets,
} from "../../utils/dictionary";
import type { ChannelOption } from "../utils/settingsChannels";
import { ChannelSettingsModal } from "../features/settings/ChannelSettingsModal";
import { useChannelEditor } from "../features/settings/useChannelEditor";
import {
  useServerSettingsData,
  type ServerSettingsData,
} from "../features/settings/useServerSettingsData";
import { ChannelOverridesCard } from "../features/settings/ChannelOverridesCard";
import { ServerConfigCard } from "../features/settings/ServerConfigCard";
import { DictionaryCard } from "../features/settings/DictionaryCard";
import DictionaryTeachingModal from "../features/settings/DictionaryTeachingModal";
import { NotionIntegrationCard } from "../features/settings/NotionIntegrationCard";
import {
  ServiceAccountsCard,
  type CreateServiceAccountInput,
} from "../features/settings/ServiceAccountsCard";

const SettingsLoadingState = () => (
  <Stack gap="xl" data-testid="settings-page-loading">
    <PageHeader
      title="Server settings"
      description="Configure how Chronote records, tags, and summarizes this server."
    />
    <Surface p="xl">
      <Center py="xl">
        <Stack gap="xs" align="center">
          <Loader color="brand" />
          <Text c="dimmed">Loading server settings...</Text>
        </Stack>
      </Center>
    </Surface>
  </Stack>
);

function DictionarySettings({
  selectedGuildId,
  trpcUtils,
  dictionaryQuery,
  dictionaryUpsertMutation,
  dictionaryRemoveMutation,
  dictionaryClearMutation,
  dictionaryTeachingOpen,
  setDictionaryTeachingOpen,
  dictionaryBudgets,
}: ServerSettingsData["dictionary"] & {
  dictionaryBudgets: DictionaryBudgets;
}) {
  const dictionaryBusy =
    dictionaryQuery.isLoading ||
    dictionaryUpsertMutation.isPending ||
    dictionaryRemoveMutation.isPending ||
    dictionaryClearMutation.isPending;

  return (
    <>
      <DictionaryCard
        busy={dictionaryBusy || !selectedGuildId}
        entries={dictionaryQuery.data?.entries ?? []}
        budgets={dictionaryBudgets}
        onUpsert={async (term, definition) => {
          if (!selectedGuildId) return;
          await dictionaryUpsertMutation.mutateAsync({
            serverId: selectedGuildId,
            term,
            definition,
          });
          await trpcUtils.dictionary.list.invalidate({
            serverId: selectedGuildId,
          });
        }}
        onRemove={async (term) => {
          if (!selectedGuildId) return;
          await dictionaryRemoveMutation.mutateAsync({
            serverId: selectedGuildId,
            term,
          });
          await trpcUtils.dictionary.list.invalidate({
            serverId: selectedGuildId,
          });
        }}
        onClear={async () => {
          if (!selectedGuildId) return;
          await dictionaryClearMutation.mutateAsync({
            serverId: selectedGuildId,
          });
          await trpcUtils.dictionary.list.invalidate({
            serverId: selectedGuildId,
          });
        }}
        onTeach={() => setDictionaryTeachingOpen(true)}
      />

      <DictionaryTeachingModal
        opened={dictionaryTeachingOpen}
        serverId={selectedGuildId ?? ""}
        onClose={() => setDictionaryTeachingOpen(false)}
        onSaved={() =>
          selectedGuildId
            ? trpcUtils.dictionary.list.invalidate({
                serverId: selectedGuildId,
              })
            : Promise.resolve()
        }
      />
    </>
  );
}

function NotionSettings({
  selectedGuildId,
  trpcUtils,
  notionStatusQuery,
  notionDestinationQuery,
  searchNotionDestinations,
  saveNotionAutomationMutation,
  disableNotionAutomationMutation,
  voiceChannels,
}: ServerSettingsData["notion"] & { voiceChannels: ChannelOption[] }) {
  const notionBusy =
    saveNotionAutomationMutation.isPending ||
    disableNotionAutomationMutation.isPending;

  const handleSaveNotionAutomation = async (input: {
    destinationPageId: string;
    autoExportEnabled: boolean;
    channelIds: string[];
    tags: string[];
  }) => {
    if (!selectedGuildId) return;
    try {
      await saveNotionAutomationMutation.mutateAsync({
        serverId: selectedGuildId,
        ...input,
      });
      notifications.show({ message: "Notion automation saved." });
      await trpcUtils.notion.automationStatus.invalidate({
        serverId: selectedGuildId,
      });
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Unable to save Notion automation right now.";
      notifications.show({ color: "red", message });
    }
  };

  const handleDisableNotionAutomation = async () => {
    if (!selectedGuildId) return;
    try {
      await disableNotionAutomationMutation.mutateAsync({
        serverId: selectedGuildId,
      });
      notifications.show({ message: "Notion automation disabled." });
      await trpcUtils.notion.automationStatus.invalidate({
        serverId: selectedGuildId,
      });
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Unable to disable Notion automation right now.";
      notifications.show({ color: "red", message });
    }
  };

  return (
    <NotionIntegrationCard
      status={notionStatusQuery.data}
      loading={notionStatusQuery.isLoading || notionStatusQuery.isFetching}
      busy={notionBusy}
      destinationPages={notionDestinationQuery.data?.pages ?? []}
      destinationLoading={
        notionDestinationQuery.isLoading || notionDestinationQuery.isFetching
      }
      voiceChannels={voiceChannels}
      onConnect={connectNotion}
      onSearchDestinations={searchNotionDestinations}
      onSave={handleSaveNotionAutomation}
      onDisable={handleDisableNotionAutomation}
    />
  );
}

function ServiceAccountSettings({
  selectedGuildId,
  trpcUtils,
  serviceAccountsQuery,
  createServiceAccountMutation,
  revokeServiceAccountMutation,
  voiceChannels,
}: ServerSettingsData["serviceAccounts"] & { voiceChannels: ChannelOption[] }) {
  const serviceAccountBusy =
    createServiceAccountMutation.isPending ||
    revokeServiceAccountMutation.isPending;

  const handleCreateServiceAccount = async (
    input: CreateServiceAccountInput,
  ) => {
    if (!selectedGuildId) return undefined;
    try {
      const result = await createServiceAccountMutation.mutateAsync({
        guildId: selectedGuildId,
        ...input,
      });
      // The raw token is returned before the list refresh is awaited. A slow
      // refetch would otherwise re-enable the form while the one-time token is
      // still hidden, and it cannot be fetched again once that view is lost.
      void trpcUtils.serviceAccounts.list.invalidate({
        guildId: selectedGuildId,
      });
      return result.token;
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Unable to create that service account right now.";
      notifications.show({ color: "red", message });
      return undefined;
    }
  };

  const handleRevokeServiceAccount = async (tokenId: string) => {
    if (!selectedGuildId) return;
    try {
      await revokeServiceAccountMutation.mutateAsync({
        guildId: selectedGuildId,
        tokenId,
      });
      notifications.show({ message: "Service account revoked." });
      await trpcUtils.serviceAccounts.list.invalidate({
        guildId: selectedGuildId,
      });
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Unable to revoke that service account right now.";
      notifications.show({ color: "red", message });
    }
  };

  return (
    <ServiceAccountsCard
      accounts={serviceAccountsQuery.data?.serviceAccounts ?? []}
      loading={serviceAccountsQuery.isLoading}
      busy={serviceAccountBusy}
      canCreate={serviceAccountsQuery.data?.canCreate ?? false}
      voiceChannels={voiceChannels}
      onCreate={handleCreateServiceAccount}
      onRevoke={handleRevokeServiceAccount}
    />
  );
}

export function PortalSettings() {
  const { serverId } = useParams({ from: "/portal/server/$serverId" });
  const { channelId } = useSearch({
    from: "/portal/server/$serverId/settings",
  });
  return (
    <Settings key={serverId} serverId={serverId} ruleChannelId={channelId} />
  );
}

export default function Settings({
  serverId,
  ruleChannelId,
}: {
  serverId?: string;
  ruleChannelId?: string;
}) {
  const data = useServerSettingsData(serverId);
  const editor = useChannelEditor(data.channels);
  const {
    overrides,
    voiceChannelMap,
    voiceChannels,
    textChannels,
    recordAllEnabled,
    availableVoiceChannels,
    defaultNotesChannelId,
    defaultNotesLabel,
  } = editor.channels;
  const {
    selectedGuildId,
    trpcUtils,
    configQuery,
    channelsQuery,
    setServerConfigMutation,
    clearServerConfigMutation,
  } = data.config;
  const configBusy =
    configQuery.isLoading || configQuery.isFetching || channelsQuery.isLoading;
  const configUiContext = useMemo(
    () => ({
      textChannels,
      ttsVoiceOptions: TTS_VOICE_OPTIONS,
    }),
    [textChannels],
  );

  const dictionaryBudgets = useMemo(() => {
    const snapshot = configQuery.data?.snapshot;
    if (!snapshot?.values) return DEFAULT_DICTIONARY_BUDGETS;
    const valuesByKey: Record<string, unknown> = {};
    Object.entries(snapshot.values).forEach(([key, entry]) => {
      valuesByKey[key] = entry.value;
    });
    return resolveDictionaryBudgets(valuesByKey, snapshot.tier);
  }, [configQuery.data?.snapshot]);

  if (data.settingsInitialLoading) {
    return <SettingsLoadingState />;
  }

  return (
    <Stack gap="xl" data-testid="settings-page">
      <PageHeader
        title="Server settings"
        description="Configure how Chronote records, tags, and summarizes this server."
      />

      {selectedGuildId && <ServerAccessPanel serverId={selectedGuildId} />}
      <LinkedAutoRecordRule
        channelId={ruleChannelId}
        overrides={overrides}
        voiceChannelMap={voiceChannelMap}
        openEditor={editor.openEditChannel}
      />

      <ServerConfigCard
        busy={configBusy || !selectedGuildId}
        registry={configQuery.data?.registry ?? []}
        snapshot={configQuery.data?.snapshot}
        overrides={configQuery.data?.overrides ?? []}
        uiContext={configUiContext}
        onSet={async (key, value) => {
          if (!selectedGuildId) return;
          await setServerConfigMutation.mutateAsync({
            serverId: selectedGuildId,
            key,
            value,
          });
        }}
        onClear={async (key) => {
          if (!selectedGuildId) return;
          await clearServerConfigMutation.mutateAsync({
            serverId: selectedGuildId,
            key,
          });
        }}
        onSaved={() =>
          selectedGuildId
            ? Promise.all([
                trpcUtils.config.server.invalidate({
                  serverId: selectedGuildId,
                }),
                trpcUtils.autorecord.list.invalidate({
                  serverId: selectedGuildId,
                }),
                trpcUtils.channelContexts.list.invalidate({
                  serverId: selectedGuildId,
                }),
                trpcUtils.meetings.list.invalidate({
                  serverId: selectedGuildId,
                }),
                trpcUtils.meetings.myList.invalidate(),
                trpcUtils.meetings.detail.invalidate(),
              ])
            : Promise.resolve()
        }
      />

      <DictionarySettings
        {...data.dictionary}
        dictionaryBudgets={dictionaryBudgets}
      />
      <NotionSettings {...data.notion} voiceChannels={voiceChannels} />
      <ServiceAccountSettings
        {...data.serviceAccounts}
        voiceChannels={voiceChannels}
      />

      <ChannelOverridesCard
        busy={editor.channelBusy}
        refreshing={editor.refreshing}
        recordAllEnabled={recordAllEnabled}
        overrides={overrides}
        availableVoiceChannels={availableVoiceChannels}
        voiceChannels={voiceChannels}
        defaultNotesChannelId={defaultNotesChannelId}
        defaultNotesLabel={defaultNotesLabel}
        onRefresh={editor.refresh}
        onAdd={editor.openAddChannel}
        onSelect={(id) => {
          const found = overrides.find((o) => o.channelId === id);
          editor.openEditChannel(
            found ?? {
              channelId: id,
              voiceLabel: voiceChannelMap.get(id) ?? "Unknown channel",
              autoRecordEnabled: false,
            },
          );
        }}
        onRemove={editor.handleRemoveOverride}
      />

      <ChannelSettingsModal editor={editor} />
    </Stack>
  );
}
