import { recordMeetingParticipantEvent } from "./services/recordingParticipantService";
import { endMeetingWithNotice } from "./botMeetingEnd";
import { getActiveMeetingLease } from "./db";
import { isShuttingDown } from "./services/shutdownSignal";
import { isEligible } from "./services/workerRegistry";
import {
  ChannelType,
  type Client,
  type TextChannel,
  type VoiceState,
} from "discord.js";
import { CONFIG_KEYS } from "./config/keys";
import { getMeeting, initializeMeeting } from "./meetings";
import { resolveMeetingNotesChannel } from "./services/meetingNotesDestinationService";
import { handleAutoStartMeeting } from "./commands/startMeeting";
import { resolveVoiceAutoRecord } from "./services/voiceAutoRecordSettings";
import { resolveMeetingVoiceSettings } from "./services/meetingVoiceSettingsService";
import {
  getSnapshotString,
  resolveConfigSnapshot,
} from "./services/unifiedConfigService";
import { getGuildLimits, type Tier } from "./services/subscriptionService";
import { parseTags } from "./utils/tags";
import {
  handleEndMeetingOther,
  persistAutoRecordSuppression,
} from "./commands/endMeeting";
import { subscribeToUserVoice, unsubscribeToVoiceUponLeaving } from "./audio";
import { autoRecordJoinSuppressionService } from "./services/autoRecordJoinSuppressionService";
import {
  MEETING_END_REASONS,
  MEETING_START_REASONS,
  type AutoRecordRule,
} from "./types/meetingLifecycle";
import { isMeetingCollectingEvents } from "./utils/meetingLifecycle";
import { checkBotPermissions } from "./utils/permissions";

async function assertEligible() {
  if (!isEligible()) throw new Error("Worker is not eligible");
}

export async function reevaluateOccupiedVoiceChannels(client: Client) {
  const channels = new Set<string>();
  for (const guild of client.guilds.cache.values())
    for (const state of guild.voiceStates.cache.values()) {
      if (
        !state.channelId ||
        !state.member ||
        state.member.user.bot ||
        channels.has(state.channelId)
      )
        continue;
      channels.add(state.channelId);
      await handleUserJoin(client, state);
    }
}

function involvesBot(
  client: Client,
  oldState: VoiceState,
  newState: VoiceState,
) {
  const botId = client.user?.id;
  return Boolean(
    botId && (oldState.member?.id === botId || newState.member?.id === botId),
  );
}

export async function handleVoiceStateUpdate(
  client: Client,
  oldState: VoiceState,
  newState: VoiceState,
) {
  // A draining worker still handles its own captures' leaves and the bot's disconnect below.
  if (isEligible() && !isShuttingDown())
    await recordSuppressionVoiceState(oldState, newState);
  if (involvesBot(client, oldState, newState)) {
    await handleBotVoiceUpdate(client, oldState, newState);
  }
  // Check if the user switched channels
  if (
    oldState.channel &&
    newState.channel &&
    oldState.channelId !== newState.channelId
  ) {
    // Handle as leave from old channel
    await handleUserLeave(client, oldState);
    // Handle as join to new channel
    await handleUserJoin(client, newState);
  }
  // Check if the user joined a voice channel
  else if (!oldState.channel && newState.channel && newState.member) {
    await handleUserJoin(client, newState);
  }
  // Check if the user left a voice channel
  else if (oldState.channel && !newState.channel && oldState.member) {
    await handleUserLeave(client, oldState);
  }
}

async function recordSuppressionVoiceState(
  oldState: VoiceState,
  newState: VoiceState,
) {
  if (!oldState.channelId || oldState.channelId === newState.channelId) return;
  const channel = oldState.guild.channels.cache.get(oldState.channelId);
  if (!channel?.isVoiceBased()) return;
  await autoRecordJoinSuppressionService.clearIfEmpty({
    guildId: oldState.guild.id,
    channelId: channel.id,
    nonBotMemberIds: () =>
      channel.members
        .filter((member) => !member.user.bot)
        .map((member) => member.id),
  });
}

async function handleBotVoiceUpdate(
  client: Client,
  oldState: VoiceState,
  newState: VoiceState,
) {
  const meeting = getMeeting(oldState.guild.id);
  if (!isMeetingCollectingEvents(meeting)) return;
  const wasInMeetingChannel = oldState.channelId === meeting.voiceChannel.id;
  const stillInMeetingChannel = newState.channelId === meeting.voiceChannel.id;
  if (wasInMeetingChannel && !stillInMeetingChannel) {
    if (meeting.sessionMode === "tts_only") {
      meeting.endReason = MEETING_END_REASONS.BOT_DISCONNECT;
      await handleEndMeetingOther(client, meeting);
      return;
    }
    if (meeting.isAutoRecording) {
      const nonBotMemberIds = meeting.voiceChannel.members
        .filter((member) => !member.user.bot)
        .map((member) => member.id);
      const didSuppress = await persistAutoRecordSuppression(
        meeting,
        "forced_disconnect",
      );
      if (!didSuppress) {
        console.log(
          `Auto-record suppression not set after forced disconnect (already suppressed or channel empty): guildId=${meeting.guildId} channelId=${meeting.voiceChannel.id} nonBotMembers=${nonBotMemberIds.length}`,
        );
      }
    }
    meeting.endReason = MEETING_END_REASONS.BOT_DISCONNECT;
    await endMeetingWithNotice(
      client,
      meeting,
      "Meeting ending because the bot was disconnected from the voice channel.",
    );
  }
}

async function resolveAutomationTextChannel(
  voiceState: VoiceState,
  tier: Tier,
): Promise<TextChannel | undefined> {
  if (!voiceState.channelId) return undefined;
  const snapshot = await resolveConfigSnapshot({
    guildId: voiceState.guild.id,
    channelId: voiceState.channelId,
    tier,
  });
  const textChannelId = getSnapshotString(
    snapshot,
    CONFIG_KEYS.notes.channelId,
    {
      trim: true,
    },
  );
  if (!textChannelId) return undefined;

  const channel =
    voiceState.guild.channels.cache.get(textChannelId) ??
    (await voiceState.guild.channels.fetch(textChannelId).catch(() => null));
  if (!channel || channel.type !== ChannelType.GuildText) {
    console.warn("Auto TTS text channel is not a guild text channel.", {
      guildId: voiceState.guild.id,
      voiceChannelId: voiceState.channelId,
      textChannelId,
    });
    return undefined;
  }
  return channel;
}

async function maybeStartAutoTtsOnly(client: Client, newState: VoiceState) {
  if (!newState.channel || !newState.member) return false;
  if (newState.member.user.id === client.user!.id) return false;

  const { subscription, limits } = await getGuildLimits(newState.guild.id);
  const voiceSettings = await resolveMeetingVoiceSettings(
    newState.guild.id,
    newState.channel.id,
    limits,
  );
  if (!voiceSettings.chatTtsEnabled || !voiceSettings.chatTtsTtsOnlyEnabled) {
    return false;
  }

  const textChannel = await resolveAutomationTextChannel(
    newState,
    subscription.tier,
  );
  if (!textChannel) {
    console.warn("Auto TTS is enabled but no text channel is configured.", {
      guildId: newState.guild.id,
      voiceChannelId: newState.channel.id,
    });
    return false;
  }

  const botMember = newState.guild.members.cache.get(client.user!.id);
  if (!botMember) return false;
  const permissionCheck = checkBotPermissions(
    newState.channel,
    textChannel,
    botMember,
    "tts_only",
  );
  if (!permissionCheck.success) {
    await assertEligible();
    await textChannel.send(
      `Cannot start TTS-only chat-to-speech in **${newState.channel.name}**. ${permissionCheck.errorMessage}`,
    );
    return false;
  }
  const meeting = await initializeMeeting({
    sessionMode: "tts_only",
    suppressionCheck: { channelId: newState.channel.id },
    captureAudio: false,
    recordBotAudio: false,
    storeChatLog: false,
    voiceChannel: newState.channel,
    textChannel,
    guild: newState.guild,
    creator: newState.member.user,
    transcribeMeeting: false,
    generateNotes: false,
    chatTtsEnabled: true,
    chatTtsVoice: voiceSettings.chatTtsVoice,
    chatTtsSpeakerPrefixMode: voiceSettings.chatTtsSpeakerPrefixMode,
    subscriptionTier: subscription.tier,
  });
  meeting.ownershipSignal?.throwIfAborted();
  await textChannel.send(
    `TTS-only chat-to-speech started in **${newState.channel.name}**. No recording or transcription is active.`,
  );
  return true;
}

async function handleUserJoin(client: Client, newState: VoiceState) {
  const meeting = getMeeting(newState.guild.id);
  if (meeting?.ownershipSignal?.aborted) return;

  // Handle existing meeting attendance
  if (
    isMeetingCollectingEvents(meeting) &&
    newState.member &&
    newState.member.user.id !== client.user!.id &&
    meeting.voiceChannel.id === newState.channelId
  ) {
    if (!recordMeetingParticipantEvent(meeting, newState, "join")) return;

    if (meeting.captureAudio !== false) {
      await subscribeToUserVoice(meeting, newState.member!.user.id);
    }
    return;
  }

  if (!meeting) return startVoiceAutomation(client, newState);
}

async function resolveDefaultRecordingTags(guildId: string, tier: Tier) {
  try {
    const snapshot = await resolveConfigSnapshot({ guildId, tier });
    const notesTagsValue = getSnapshotString(snapshot, CONFIG_KEYS.notes.tags, {
      trim: true,
    });
    if (notesTagsValue) return parseTags(notesTagsValue);
  } catch (error) {
    console.error("Failed to resolve server config defaults", error);
  }
}

async function startVoiceAutomation(client: Client, newState: VoiceState) {
  if (
    !newState.channel ||
    !newState.member ||
    newState.member.user.id === client.user!.id
  )
    return;
  if (!isEligible()) return;
  const activeLease = await getActiveMeetingLease(newState.guild.id);
  if (
    activeLease &&
    activeLease.leaseExpiresAt >= Math.floor(Date.now() / 1000)
  )
    return;
  if (
    await autoRecordJoinSuppressionService.shouldSuppressAutoJoin(
      newState.guild.id,
      newState.channelId!,
    )
  ) {
    console.log(
      `Auto-record suppressed for channel ${newState.channelId} until it becomes empty again.`,
    );
    return;
  }
  try {
    const { setting: autoRecordSetting, demoOutputChannelId } =
      await resolveVoiceAutoRecord(newState.guild.id, newState.channel.id);
    if (!autoRecordSetting?.enabled) {
      await maybeStartAutoTtsOnly(client, newState);
      return;
    }
    const { subscription, limits } = await getGuildLimits(newState.guild.id);
    const defaultTags = await resolveDefaultRecordingTags(
      newState.guild.id,
      subscription.tier,
    );
    const textChannel = await resolveMeetingNotesChannel({
      guild: newState.guild,
      voiceChannelId: newState.channel.id,
    });
    console.log(
      `Auto-starting recording in ${newState.channel.name} due to auto-record settings`,
    );
    const {
      liveVoiceEnabled,
      liveVoiceCommandsEnabled,
      liveVoiceTtsVoice,
      chatTtsEnabled,
      chatTtsVoice,
      chatTtsSpeakerPrefixMode,
    } = await resolveMeetingVoiceSettings(
      newState.guild.id,
      newState.channelId!,
      limits,
    );
    const tags = autoRecordSetting.tags ?? defaultTags;
    const startReason = autoRecordSetting.recordAll
      ? MEETING_START_REASONS.AUTO_RECORD_ALL
      : MEETING_START_REASONS.AUTO_RECORD_CHANNEL;
    const startTriggeredByUserId = newState.member.user.id;
    const autoRecordRule: AutoRecordRule = {
      mode: autoRecordSetting.recordAll ? "all" : "channel",
      channelId: autoRecordSetting.channelId,
    };
    await handleAutoStartMeeting(client, newState.channel, textChannel, {
      assertAdmission: assertEligible,
      tags,
      liveVoiceEnabled,
      liveVoiceCommandsEnabled,
      liveVoiceTtsVoice,
      chatTtsEnabled,
      chatTtsVoice,
      chatTtsSpeakerPrefixMode,
      startReason,
      startTriggeredByUserId,
      autoRecordRule,
      guidedDemo: textChannel.id === demoOutputChannelId,
    });
  } catch (error) {
    console.error("Error checking voice automation settings:", error);
  }
}

async function handleUserLeave(client: Client, oldState: VoiceState) {
  const meeting = getMeeting(oldState.guild.id);
  if (
    isMeetingCollectingEvents(meeting) &&
    oldState.member &&
    oldState.member.user.id !== client.user!.id &&
    meeting.voiceChannel.id === oldState.channelId
  ) {
    if (!recordMeetingParticipantEvent(meeting, oldState, "leave")) return;

    if (meeting.captureAudio !== false) {
      unsubscribeToVoiceUponLeaving(meeting, oldState.member!.user.id);
    }

    if (meeting.voiceChannel.members.size <= 1) {
      if (meeting.sessionMode === "tts_only") {
        meeting.endReason = MEETING_END_REASONS.CHANNEL_EMPTY;
        await handleEndMeetingOther(client, meeting);
        await meeting.textChannel.send(
          "TTS-only session ended because the voice channel is empty.",
        );
        return;
      }
      if (!meeting.endReason) {
        meeting.endReason = MEETING_END_REASONS.CHANNEL_EMPTY;
      }
      await endMeetingWithNotice(
        client,
        meeting,
        "Meeting ending due to nobody being left in the voice channel.",
      );
    }
  }
}
