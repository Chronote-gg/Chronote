import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  MessageFlags,
  PermissionsBitField,
  type ButtonInteraction,
} from "discord.js";
import {
  createChannelAutoRecord,
  getAutoRecordSetupAvailability,
} from "../services/autorecordService";
import { getChronoteDemo } from "../services/chronoteDemo";
import { config } from "../services/configService";
import { deferInteractionUpdate } from "../services/interactionResponseService";
import { getMeetingHistoryService } from "../services/meetingHistoryService";
import {
  autoRecordSetupId,
  isAutoRecordSetupMeeting,
  parseAutoRecordSetupId,
} from "../utils/autoRecordSetup";
import { checkBotPermissions } from "../utils/permissions";
import { buildPortalAutoRecordUrl } from "../utils/portalLinks";

export const isAutoRecordSetupButton = (id: string) =>
  parseAutoRecordSetupId(id) !== undefined;

function manageRule(guildId: string, channelId?: string) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setLabel(channelId ? "Manage this rule" : "Open server settings")
      .setStyle(ButtonStyle.Link)
      .setURL(
        buildPortalAutoRecordUrl({
          baseUrl: config.frontend.siteUrl,
          guildId,
          channelId,
        }),
      ),
  );
}

export async function handleAutoRecordSetupButton(
  interaction: ButtonInteraction,
) {
  const parsed = parseAutoRecordSetupId(interaction.customId);
  const guild = interaction.guild;
  if (!parsed || !guild) return;
  const { action, historyKey, textChannelId } = parsed;
  const blocked =
    "This meeting is no longer available for auto-recording setup.";
  if (action === "open") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  } else if (interaction.message.flags.has(MessageFlags.Ephemeral)) {
    await deferInteractionUpdate(interaction);
  } else {
    await interaction.reply({
      content: blocked,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const respond = (
    content: string,
    components: ActionRowBuilder<ButtonBuilder>[] = [],
  ) =>
    interaction.editReply({
      content,
      components,
      allowedMentions: { parse: [] },
    });

  if (action === "cancel") {
    await respond("Auto-recording setup cancelled.");
    return;
  }

  try {
    const member = await guild.members.fetch({
      user: interaction.user.id,
      force: true,
    });
    if (!member.permissions.has(PermissionsBitField.Flags.ManageChannels)) {
      await respond(
        "You need the Manage Channels permission to set up auto-recording.",
      );
      return;
    }

    const history = await getMeetingHistoryService(guild.id, historyKey);
    if (
      !history ||
      !isAutoRecordSetupMeeting(history) ||
      history.notesChannelId !== textChannelId ||
      interaction.channelId !== textChannelId ||
      (action === "open" &&
        (interaction.message.author.id !== interaction.client.user.id ||
          history.notesMessageIds?.at(-1) !== interaction.message.id))
    ) {
      await respond(blocked);
      return;
    }

    const [voice, text, botMember, demo] = await Promise.all([
      guild.channels.fetch(history.channelId, { force: true }),
      guild.channels.fetch(textChannelId, { force: true }),
      guild.members.fetchMe(),
      getChronoteDemo(),
    ]);
    if (
      voice?.type !== ChannelType.GuildVoice ||
      text?.type !== ChannelType.GuildText ||
      (demo?.guildId === guild.id && demo.voiceChannelId === voice.id) ||
      !voice
        .permissionsFor(member)
        ?.has(PermissionsBitField.Flags.ViewChannel) ||
      !text
        .permissionsFor(member)
        ?.has([
          PermissionsBitField.Flags.ViewChannel,
          PermissionsBitField.Flags.ReadMessageHistory,
        ])
    ) {
      await respond(blocked);
      return;
    }

    const setup = {
      guildId: guild.id,
      channelId: voice.id,
      textChannelId: text.id,
    };
    const handleUnavailable = async () => {
      const status = await getAutoRecordSetupAvailability(setup);
      if (status === "available") return false;
      const active = status === "channel" || status === "server";
      await respond(
        active
          ? `Auto-recording is already enabled for <#${voice.id}>.`
          : "Channel settings changed. Review them in the portal.",
        [manageRule(guild.id, status === "channel" ? voice.id : undefined)],
      );
      return true;
    };
    if (await handleUnavailable()) return;

    const permissions = checkBotPermissions(voice, text, botMember);
    if (!permissions.success) {
      await respond(
        `I can't enable auto-recording yet. ${permissions.errorMessage}`,
      );
      return;
    }

    if (action === "open") {
      const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(autoRecordSetupId("enable", historyKey, text.id))
          .setLabel("Enable auto-recording")
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(autoRecordSetupId("cancel", historyKey, text.id))
          .setLabel("Cancel")
          .setStyle(ButtonStyle.Secondary),
      );
      await respond(
        `Chronote will automatically record future meetings in <#${voice.id}> and post notes in <#${text.id}>.`,
        [buttons],
      );
      return;
    }

    if (await createChannelAutoRecord({ ...setup, userId: member.id })) {
      const portalHelp = member.permissions.has(
        PermissionsBitField.Flags.ManageGuild,
      )
        ? ""
        : "\nThe portal editor requires Manage Server. You can also manage auto-recording with `/autorecord`.";

      await respond(
        `Auto-recording is enabled for <#${voice.id}>. Notes will go to <#${text.id}>.${portalHelp}`,
        [manageRule(guild.id, voice.id)],
      );
    } else if (!(await handleUnavailable())) {
      await respond("Channel settings changed. Review them in the portal.", [
        manageRule(guild.id),
      ]);
    }
  } catch (error) {
    console.warn("Could not set up auto-recording from meeting notes", error);
    await respond(
      "Could not complete auto-recording setup. Try again from the meeting notes.",
    );
  }
}
