import { CONFIG_KEYS } from "../config/keys";
import type {
  AutoRecordSettings,
  ChannelContext,
  ConfigOverrideRecord,
  ServerContext,
} from "../types/db";
import type { DiscordGuild } from "./types";

export function buildMockConfigOverrides({
  serverContexts,
  channelContexts,
  autoRecordByGuild,
  userGuilds,
  userId,
  now,
}: {
  serverContexts: ReadonlyMap<string, ServerContext>;
  channelContexts: ReadonlyMap<string, ChannelContext>;
  autoRecordByGuild: ReadonlyMap<string, AutoRecordSettings[]>;
  userGuilds: readonly DiscordGuild[];
  userId: string;
  now: string;
}) {
  const configOverrides = new Map<string, ConfigOverrideRecord>();

  const forScope =
    (scopeId: string, updatedAt: string, updatedBy: string) =>
    (configKey: string, value: unknown) => {
      configOverrides.set(`${scopeId}#${configKey}`, {
        scopeId,
        configKey,
        value,
        updatedAt,
        updatedBy,
      });
    };

  serverContexts.forEach((context) => {
    const set = forScope(
      `server#${context.guildId}`,
      context.updatedAt,
      context.updatedBy,
    );
    set(CONFIG_KEYS.context.instructions, context.context);
    if (context.defaultNotesChannelId)
      set(CONFIG_KEYS.notes.channelId, context.defaultNotesChannelId);
    if (context.defaultTags?.length)
      set(CONFIG_KEYS.notes.tags, context.defaultTags.join(", "));
    if (context.liveVoiceEnabled !== undefined)
      set(CONFIG_KEYS.liveVoice.enabled, context.liveVoiceEnabled);
    if (context.liveVoiceCommandsEnabled !== undefined)
      set(
        CONFIG_KEYS.liveVoice.commandsEnabled,
        context.liveVoiceCommandsEnabled,
      );
    if (context.liveVoiceTtsVoice)
      set(CONFIG_KEYS.liveVoice.ttsVoice, context.liveVoiceTtsVoice);
    if (context.chatTtsEnabled !== undefined)
      set(CONFIG_KEYS.chatTts.enabled, context.chatTtsEnabled);
    if (context.chatTtsVoice)
      set(CONFIG_KEYS.chatTts.voice, context.chatTtsVoice);
    if (context.askMembersEnabled !== undefined)
      set(CONFIG_KEYS.ask.membersEnabled, context.askMembersEnabled);
    if (context.askSharingPolicy)
      set(CONFIG_KEYS.ask.sharingPolicy, context.askSharingPolicy);
  });

  channelContexts.forEach((context) => {
    const set = forScope(
      `channel#${context.guildId}#${context.channelId}`,
      context.updatedAt,
      context.updatedBy,
    );
    if (context.context) set(CONFIG_KEYS.context.instructions, context.context);
    if (context.liveVoiceEnabled !== undefined)
      set(CONFIG_KEYS.liveVoice.enabled, context.liveVoiceEnabled);
    if (context.liveVoiceCommandsEnabled !== undefined)
      set(
        CONFIG_KEYS.liveVoice.commandsEnabled,
        context.liveVoiceCommandsEnabled,
      );
    if (context.chatTtsEnabled !== undefined)
      set(CONFIG_KEYS.chatTts.enabled, context.chatTtsEnabled);
  });

  autoRecordByGuild.forEach((rules, guildId) => {
    rules.forEach((rule) => {
      const scopeId =
        rule.recordAll || rule.channelId === "ALL"
          ? `server#${guildId}`
          : `channel#${guildId}#${rule.channelId}`;
      const set = forScope(scopeId, rule.createdAt, rule.createdBy);
      set(CONFIG_KEYS.autorecord.enabled, rule.enabled);
      if (rule.enabled && rule.textChannelId)
        set(CONFIG_KEYS.notes.channelId, rule.textChannelId);
      if (rule.enabled && rule.tags?.length)
        set(CONFIG_KEYS.notes.tags, rule.tags.join(", "));
    });
  });

  userGuilds.forEach((guild) => {
    const scopeId = `server#${guild.id}`;
    const set = forScope(scopeId, now, userId);
    const ensureDefault = (key: string, value: unknown) => {
      if (!configOverrides.has(`${scopeId}#${key}`)) set(key, value);
    };
    ensureDefault(CONFIG_KEYS.features.experimental, false);
    ensureDefault(CONFIG_KEYS.autorecord.enabled, false);
    ensureDefault(CONFIG_KEYS.liveVoice.enabled, false);
    ensureDefault(CONFIG_KEYS.liveVoice.commandsEnabled, false);
    ensureDefault(CONFIG_KEYS.chatTts.enabled, false);
    ensureDefault(CONFIG_KEYS.ask.membersEnabled, true);
    ensureDefault(CONFIG_KEYS.ask.sharingPolicy, "server");
    ensureDefault(CONFIG_KEYS.meetings.sharingPolicy, "server");
  });

  return configOverrides;
}
