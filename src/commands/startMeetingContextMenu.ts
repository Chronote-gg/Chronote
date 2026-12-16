import {
  ApplicationCommandType,
  ContextMenuCommandBuilder,
  type Client,
  type UserContextMenuCommandInteraction,
} from "discord.js";
import { recordDiscordStartResult } from "../services/meetingStartAnalytics";
import { fetchGuildMember } from "../utils/guildMembers";
import { handleRequestStartMeeting } from "./startMeeting";

export const START_MEETING_CONTEXT_COMMAND_NAME = "Start meeting";

export const startMeetingContextCommand = new ContextMenuCommandBuilder()
  .setName(START_MEETING_CONTEXT_COMMAND_NAME)
  .setType(ApplicationCommandType.User)
  .setDMPermission(false);

type TargetVoiceValidation =
  | { ok: true }
  | {
      ok: false;
      reason:
        | "missing-guild"
        | "invoker-not-in-voice"
        | "target-not-in-voice"
        | "target-in-different-voice";
      message: string;
      invokerVoiceChannelId?: string | null;
      targetVoiceChannelId?: string | null;
    };

const START_MEETING_CONTEXT_DM_ACK =
  "I sent you a DM with why Start meeting did not run.";

async function validateTargetVoiceChannel(
  interaction: UserContextMenuCommandInteraction,
  botUserId: string,
): Promise<TargetVoiceValidation> {
  const guild = interaction.guild;
  if (!guild) {
    return {
      ok: false,
      reason: "missing-guild",
      message: "Start meeting can only be used in a server.",
    };
  }

  const invokerMember = await fetchGuildMember(guild, interaction.user.id);
  const invokerVoiceChannelId = invokerMember?.voice.channelId ?? null;
  if (!invokerVoiceChannelId) {
    return {
      ok: false,
      reason: "invoker-not-in-voice",
      message:
        "Join a voice channel, then use Start meeting on yourself, Chronote, or someone in that voice channel.",
      invokerVoiceChannelId,
    };
  }

  const targetUserId = interaction.targetUser.id;
  if (targetUserId === botUserId || targetUserId === interaction.user.id) {
    return { ok: true };
  }

  const targetMember = await fetchGuildMember(guild, targetUserId);
  const targetVoiceChannelId = targetMember?.voice.channelId ?? null;
  if (!targetVoiceChannelId) {
    return {
      ok: false,
      reason: "target-not-in-voice",
      message:
        "I did not start a meeting because the selected user is not in a voice channel. Use Start meeting on yourself, Chronote, or someone in your current voice channel.",
      invokerVoiceChannelId,
      targetVoiceChannelId,
    };
  }

  if (targetVoiceChannelId !== invokerVoiceChannelId) {
    return {
      ok: false,
      reason: "target-in-different-voice",
      message:
        "I did not start a meeting because the selected user is in a different voice channel. Use Start meeting on yourself, Chronote, or someone in your current voice channel.",
      invokerVoiceChannelId,
      targetVoiceChannelId,
    };
  }

  return { ok: true };
}

async function replyWithDmError(
  interaction: UserContextMenuCommandInteraction,
  validation: Exclude<TargetVoiceValidation, { ok: true }>,
) {
  console.log("Start meeting context menu blocked", {
    guildId: interaction.guildId,
    reason: validation.reason,
    invokerVoiceChannelId: validation.invokerVoiceChannelId,
    targetVoiceChannelId: validation.targetVoiceChannelId,
  });

  let dmSent = true;
  try {
    await interaction.user.send(validation.message);
  } catch (error) {
    dmSent = false;
    console.warn("Failed to DM Start meeting context menu error", {
      guildId: interaction.guildId,
      reason: validation.reason,
      error,
    });
  }

  await interaction.editReply({
    content: dmSent ? START_MEETING_CONTEXT_DM_ACK : validation.message,
  });
}

export async function handleStartMeetingContextCommand(
  client: Client,
  interaction: UserContextMenuCommandInteraction,
) {
  const botUserId = client.user?.id;
  if (!botUserId) {
    recordDiscordStartResult(interaction, "context_menu", {
      outcome: "blocked",
      reason: "bot_unavailable",
    });
    await interaction.reply({
      content: "The bot is still starting up. Try again in a moment.",
      ephemeral: true,
    });
    return;
  }

  let validation: TargetVoiceValidation;
  try {
    await interaction.deferReply({ ephemeral: true });
    validation = await validateTargetVoiceChannel(interaction, botUserId);
  } catch (error) {
    recordDiscordStartResult(interaction, "context_menu", {
      outcome: "failed",
      reason: interaction.deferred
        ? "preparation_failed"
        : "interaction_failed",
    });
    throw error;
  }
  if (!validation.ok) {
    const reasons = {
      "missing-guild": "channel_unavailable",
      "invoker-not-in-voice": "not_in_voice",
      "target-not-in-voice": "target_not_in_voice",
      "target-in-different-voice": "different_voice_channel",
    } as const;
    recordDiscordStartResult(interaction, "context_menu", {
      outcome: "blocked",
      reason: reasons[validation.reason],
    });
    await replyWithDmError(interaction, validation);
    return;
  }

  await handleRequestStartMeeting(interaction, {
    deferredEphemeralReply: true,
    ephemeralErrors: true,
  });
}
