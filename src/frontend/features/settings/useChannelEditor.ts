import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useDisclosure } from "@mantine/hooks";
import { useAuthNavigationBlocker } from "../../hooks/useAuthNavigationBlocker";
import type { ResolvedConfigSnapshotInput } from "../../types/configSnapshot";
import {
  buildChannelOverrides,
  formatChannelLabel,
  type ChannelOption,
  type ChannelOverride,
} from "../../utils/settingsChannels";
import { CONFIG_KEYS } from "../../../config/keys";
import { parseTags } from "../../../utils/tags";
import type { ServerSettingsData } from "./useServerSettingsData";

type ChannelData = ServerSettingsData["channels"];
export type OverrideMode = "inherit" | "on" | "off";

const overrideModeFromBoolean = (value: boolean | undefined): OverrideMode =>
  value === undefined ? "inherit" : value ? "on" : "off";

const overrideValue = (mode: OverrideMode) =>
  mode === "inherit" ? null : mode === "on";

function channelDefaults(
  snapshot: ResolvedConfigSnapshotInput | undefined,
  recordAllChannelId?: string,
) {
  const serverNotesChannelValue =
    snapshot?.values[CONFIG_KEYS.notes.channelId]?.value;
  const serverChatTtsEnabled = Boolean(
    snapshot?.values[CONFIG_KEYS.chatTts.enabled]?.value,
  );
  const serverTtsOnlyValue =
    snapshot?.values[CONFIG_KEYS.chatTts.ttsOnlyEnabled]?.value;
  const serverTtsOnlyEnabled =
    serverTtsOnlyValue === undefined ? true : Boolean(serverTtsOnlyValue);
  const serverNotesChannelId =
    typeof serverNotesChannelValue === "string" &&
    serverNotesChannelValue.trim().length > 0
      ? serverNotesChannelValue
      : null;
  const defaultNotesChannelId =
    serverNotesChannelId ?? recordAllChannelId ?? null;
  return { serverChatTtsEnabled, serverTtsOnlyEnabled, defaultNotesChannelId };
}

function findChannel(
  access: ReadonlyMap<string, ChannelOption>,
  channelId: string | null,
) {
  return channelId ? access.get(channelId) : undefined;
}

function useChannelOptions({
  rulesQuery,
  channelReadersQuery,
  channelContextsQuery,
  channelsQuery,
  configQuery,
}: ChannelData) {
  const autoRecordRules = rulesQuery.data?.rules ?? [];
  const recordAllRule = autoRecordRules.find((rule) => rule.recordAll) ?? null;
  const channelRules = autoRecordRules.filter((rule) => !rule.recordAll);
  const channelContexts = channelContextsQuery.data?.contexts ?? [];
  const recordAllEnabled = Boolean(recordAllRule);
  const defaults = channelDefaults(
    configQuery.data?.snapshot,
    recordAllRule?.textChannelId,
  );
  const { defaultNotesChannelId } = defaults;

  const voiceChannels = useMemo<ChannelOption[]>(
    () =>
      (channelsQuery.data?.voiceChannels ?? []).map((channel) => ({
        value: channel.id,
        label: channel.name,
        botAccess: channel.botAccess,
        missingPermissions: channel.missingPermissions ?? [],
      })),
    [channelsQuery.data],
  );
  const textChannels = useMemo<ChannelOption[]>(
    () =>
      (channelsQuery.data?.textChannels ?? []).map((channel) => ({
        value: channel.id,
        label: channel.name.startsWith("#") ? channel.name : `#${channel.name}`,
        botAccess: channel.botAccess,
        missingPermissions: channel.missingPermissions ?? [],
      })),
    [channelsQuery.data],
  );

  const voiceChannelMap = useMemo(
    () =>
      new Map(voiceChannels.map((channel) => [channel.value, channel.label])),
    [voiceChannels],
  );
  const textChannelMap = useMemo(
    () =>
      new Map(
        textChannels.map((channel) => [
          channel.value,
          formatChannelLabel(channel),
        ]),
      ),
    [textChannels],
  );
  const voiceChannelAccess = useMemo(
    () => new Map(voiceChannels.map((channel) => [channel.value, channel])),
    [voiceChannels],
  );
  const textChannelAccess = useMemo(
    () => new Map(textChannels.map((channel) => [channel.value, channel])),
    [textChannels],
  );
  const defaultNotesAccess = findChannel(
    textChannelAccess,
    defaultNotesChannelId,
  );
  const defaultNotesLabel = defaultNotesAccess
    ? formatChannelLabel(defaultNotesAccess)
    : undefined;

  const overrides = useMemo(
    () =>
      buildChannelOverrides({
        channelRules,
        channelReaders: channelReadersQuery.data,
        channelContexts,
        voiceChannelMap,
        textChannelMap,
        defaultNotesChannelId,
      }),
    [
      channelRules,
      channelReadersQuery.data,
      channelContexts,
      voiceChannelMap,
      textChannelMap,
      defaultNotesChannelId,
    ],
  );

  const usedChannelIds = useMemo(
    () => new Set(overrides.map((override) => override.channelId)),
    [overrides],
  );
  const availableVoiceChannels = useMemo(
    () => voiceChannels.filter((channel) => !usedChannelIds.has(channel.value)),
    [voiceChannels, usedChannelIds],
  );

  return {
    ...defaults,
    recordAllEnabled,
    voiceChannels,
    textChannels,
    voiceChannelMap,
    voiceChannelAccess,
    textChannelAccess,
    defaultNotesLabel,
    overrides,
    availableVoiceChannels,
  };
}

function missingPermissions(channel: ChannelOption | undefined) {
  return channel && !channel.botAccess ? channel.missingPermissions : [];
}

function channelAccess(
  channels: ReturnType<typeof useChannelOptions>,
  draft: {
    selectedGuildId: string | null;
    channelVoiceChannelId: string | null;
    channelTextChannelId: string | null;
    channelAutoRecord: boolean;
    channelChatTtsMode: OverrideMode;
    channelChatTtsTtsOnlyMode: OverrideMode;
  },
) {
  const {
    selectedGuildId,
    channelVoiceChannelId,
    channelTextChannelId,
    channelAutoRecord,
    channelChatTtsMode,
    channelChatTtsTtsOnlyMode,
  } = draft;
  const {
    voiceChannelAccess,
    textChannelAccess,
    serverChatTtsEnabled,
    serverTtsOnlyEnabled,
    defaultNotesChannelId,
  } = channels;
  const selectedVoiceChannel = findChannel(
    voiceChannelAccess,
    channelVoiceChannelId,
  );
  const effectiveChannelChatTtsEnabled =
    overrideValue(channelChatTtsMode) ?? serverChatTtsEnabled;
  const effectiveChannelTtsOnlyEnabled =
    overrideValue(channelChatTtsTtsOnlyMode) ?? serverTtsOnlyEnabled;
  const channelNeedsStatusChannel =
    channelAutoRecord ||
    (effectiveChannelChatTtsEnabled && effectiveChannelTtsOnlyEnabled);
  const resolvedTextChannelId = channelTextChannelId ?? defaultNotesChannelId;
  const selectedTextChannel = findChannel(
    textChannelAccess,
    resolvedTextChannelId,
  );
  const voiceMissingPermissions = missingPermissions(selectedVoiceChannel);
  const textMissingPermissions = missingPermissions(selectedTextChannel);
  const missingStatusChannel =
    channelNeedsStatusChannel && !resolvedTextChannelId;
  const unavailableNotesChannel = Boolean(
    resolvedTextChannelId && !selectedTextChannel,
  );
  const channelSaveDisabled =
    !selectedGuildId ||
    !channelVoiceChannelId ||
    voiceMissingPermissions.length > 0 ||
    missingStatusChannel ||
    Boolean(resolvedTextChannelId && !selectedTextChannel?.botAccess);
  return {
    voiceMissingPermissions,
    textMissingPermissions,
    missingStatusChannel,
    unavailableNotesChannel,
    channelSaveDisabled,
  };
}

export function useChannelEditor(data: ChannelData) {
  const {
    selectedGuildId,
    trpcUtils,
    rulesQuery,
    channelsQuery,
    channelContextsQuery,
    addRuleMutation,
    removeRuleMutation,
    setChannelContextMutation,
    clearChannelContextMutation,
  } = data;
  const [channelModalOpen, channelModal] = useDisclosure(false);
  const [editingChannelId, setEditingChannelId] = useState<string | null>(null);
  const [channelVoiceChannelId, setChannelVoiceChannelId] = useState<
    string | null
  >(null);
  const [channelAutoRecord, setChannelAutoRecord] = useState(false);
  const [channelSaveError, setChannelSaveError] = useState<string | null>(null);
  const [channelTextChannelId, setChannelTextChannelId] = useState<
    string | null
  >(null);
  const [channelTags, setChannelTags] = useState("");
  const [channelContext, setChannelContext] = useState("");
  useAuthNavigationBlocker(channelModalOpen);
  const [channelLiveVoiceMode, setChannelLiveVoiceMode] =
    useState<OverrideMode>("inherit");
  const [channelLiveVoiceCommandsMode, setChannelLiveVoiceCommandsMode] =
    useState<OverrideMode>("inherit");
  const [channelChatTtsMode, setChannelChatTtsMode] =
    useState<OverrideMode>("inherit");
  const [channelChatTtsTtsOnlyMode, setChannelChatTtsTtsOnlyMode] =
    useState<OverrideMode>("inherit");

  const resetChannelDraft = () => {
    setEditingChannelId(null);
    setChannelVoiceChannelId(null);
    setChannelAutoRecord(false);
    setChannelSaveError(null);
    setChannelTextChannelId(null);
    setChannelTags("");
    setChannelContext("");
    setChannelLiveVoiceMode("inherit");
    setChannelLiveVoiceCommandsMode("inherit");
    setChannelChatTtsMode("inherit");
    setChannelChatTtsTtsOnlyMode("inherit");
  };

  useLayoutEffect(() => {
    resetChannelDraft();
    channelModal.close();
  }, [selectedGuildId]);

  useEffect(() => {
    if (!channelModalOpen || editingChannelId) return;
    if (channelTags) return;
    setChannelTags("");
  }, [channelModalOpen, editingChannelId, channelTags]);

  const channels = useChannelOptions(data);
  const { overrides } = channels;
  const channelBusy =
    rulesQuery.isLoading ||
    channelsQuery.isLoading ||
    channelContextsQuery.isLoading ||
    addRuleMutation.isPending ||
    removeRuleMutation.isPending ||
    setChannelContextMutation.isPending ||
    clearChannelContextMutation.isPending;

  const openAddChannel = () => {
    resetChannelDraft();
    channelModal.open();
  };

  const openEditChannel = (override: ChannelOverride) => {
    setChannelSaveError(null);
    setEditingChannelId(override.channelId);
    setChannelVoiceChannelId(override.channelId);
    setChannelAutoRecord(override.autoRecordEnabled);
    setChannelTextChannelId(override.textChannelId ?? null);
    setChannelTags(override.tags?.join(", ") ?? "");
    setChannelContext(override.context ?? "");
    setChannelLiveVoiceMode(overrideModeFromBoolean(override.liveVoiceEnabled));
    setChannelLiveVoiceCommandsMode(
      overrideModeFromBoolean(override.liveVoiceCommandsEnabled),
    );
    setChannelChatTtsMode(overrideModeFromBoolean(override.chatTtsEnabled));
    setChannelChatTtsTtsOnlyMode(
      overrideModeFromBoolean(override.chatTtsTtsOnlyEnabled),
    );
    channelModal.open();
  };

  const access = channelAccess(channels, {
    selectedGuildId,
    channelVoiceChannelId,
    channelTextChannelId,
    channelAutoRecord,
    channelChatTtsMode,
    channelChatTtsTtsOnlyMode,
  });

  const invalidateChannelSettings = (serverId: string) =>
    Promise.all([
      trpcUtils.autorecord.list.invalidate({ serverId }),
      trpcUtils.channelContexts.list.invalidate({ serverId }),
    ]);

  const handleSaveChannel = async () => {
    if (!selectedGuildId || !channelVoiceChannelId) return;
    if (access.channelSaveDisabled) return;
    const existingOverride = overrides.find(
      (override) => override.channelId === channelVoiceChannelId,
    );
    const trimmedContext = channelContext.trim();
    setChannelSaveError(null);
    try {
      await setChannelContextMutation.mutateAsync({
        serverId: selectedGuildId,
        channelId: channelVoiceChannelId,
        context: trimmedContext.length > 0 ? trimmedContext : undefined,
        defaultNotesChannelId: channelTextChannelId,
        liveVoiceEnabled: overrideValue(channelLiveVoiceMode),
        liveVoiceCommandsEnabled: overrideValue(channelLiveVoiceCommandsMode),
        chatTtsEnabled: overrideValue(channelChatTtsMode),
        chatTtsTtsOnlyEnabled: overrideValue(channelChatTtsTtsOnlyMode),
      });
      if (channelAutoRecord) {
        await addRuleMutation.mutateAsync({
          serverId: selectedGuildId,
          mode: "one",
          voiceChannelId: channelVoiceChannelId,
          tags: parseTags(channelTags),
        });
      } else if (existingOverride?.autoRecordEnabled) {
        await removeRuleMutation.mutateAsync({
          serverId: selectedGuildId,
          channelId: channelVoiceChannelId,
        });
      }
      await invalidateChannelSettings(selectedGuildId);
      channelModal.close();
    } catch (error) {
      console.error("Failed to save channel settings", error);
      setChannelSaveError("Could not save channel settings. Try again.");
    }
  };

  const handleRemoveOverride = async (override: ChannelOverride) => {
    if (!selectedGuildId) return;
    const tasks: Promise<unknown>[] = [];
    if (override.autoRecordEnabled) {
      tasks.push(
        removeRuleMutation.mutateAsync({
          serverId: selectedGuildId,
          channelId: override.channelId,
        }),
      );
    }
    if (
      override.context ||
      override.defaultNotesChannelId !== undefined ||
      override.liveVoiceEnabled !== undefined ||
      override.liveVoiceCommandsEnabled !== undefined ||
      override.chatTtsEnabled !== undefined ||
      override.chatTtsTtsOnlyEnabled !== undefined
    ) {
      tasks.push(
        clearChannelContextMutation.mutateAsync({
          serverId: selectedGuildId,
          channelId: override.channelId,
        }),
      );
    }
    try {
      await Promise.all(tasks);
      await invalidateChannelSettings(selectedGuildId);
    } catch (error) {
      console.error("Failed to remove channel override", error);
    }
  };

  return {
    selectedGuildId,
    channels,
    access,
    channelBusy,
    loading: channelsQuery.isLoading,
    refreshing: channelsQuery.isFetching,
    refresh: () => channelsQuery.refetch(),
    openAddChannel,
    openEditChannel,
    handleRemoveOverride,
    handleSaveChannel,
    channelModalOpen,
    close: channelModal.close,
    editingChannelId,
    channelSaveError,
    channelVoiceChannelId,
    setChannelVoiceChannelId,
    channelAutoRecord,
    setChannelAutoRecord,
    channelTextChannelId,
    setChannelTextChannelId,
    channelTags,
    setChannelTags,
    channelContext,
    setChannelContext,
    channelLiveVoiceMode,
    setChannelLiveVoiceMode,
    channelLiveVoiceCommandsMode,
    setChannelLiveVoiceCommandsMode,
    channelChatTtsMode,
    setChannelChatTtsMode,
    channelChatTtsTtsOnlyMode,
    setChannelChatTtsTtsOnlyMode,
  };
}

export type ChannelEditor = ReturnType<typeof useChannelEditor>;
