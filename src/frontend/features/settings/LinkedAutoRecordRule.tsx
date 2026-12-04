import { Alert } from "@mantine/core";
import { useEffect, useEffectEvent, useState } from "react";
import { useGuildContext } from "../../contexts/GuildContext";
import type { ChannelOverride } from "../../utils/settingsChannels";

export function useServerSettingsTarget(serverId?: string) {
  const { selectedGuildId, loading } = useGuildContext();
  return {
    selectedGuildId: serverId ?? selectedGuildId,
    guildLoading: loading,
  };
}

export function LinkedAutoRecordRule({
  channelId,
  overrides,
  voiceChannelMap,
  openEditor,
}: {
  channelId?: string;
  overrides: ChannelOverride[];
  voiceChannelMap: ReadonlyMap<string, string>;
  openEditor: (override: ChannelOverride) => void;
}) {
  const [openedRuleId, setOpenedRuleId] = useState<string>();
  const openRule = useEffectEvent(openEditor);
  const linkedRule =
    channelId && voiceChannelMap.has(channelId)
      ? overrides.find(
          (rule) => rule.channelId === channelId && rule.autoRecordEnabled,
        )
      : undefined;
  useEffect(() => {
    if (!linkedRule || openedRuleId === linkedRule.channelId) return;
    setOpenedRuleId(linkedRule.channelId);
    openRule(linkedRule);
  }, [linkedRule, openedRuleId]);
  if (!channelId || linkedRule || openedRuleId === channelId) return null;
  return (
    <Alert color="yellow" title="Auto-record rule unavailable">
      This rule may have been removed, or you may no longer have access to it.
    </Alert>
  );
}
