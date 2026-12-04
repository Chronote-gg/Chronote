import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  DiscordAPIError,
  RESTJSONErrorCodes,
  MessageFlags,
  PermissionsBitField,
  type ButtonInteraction,
  type Guild,
  type GuildMember,
} from "discord.js";
import {
  createChannelAutoRecord,
  getAutoRecordSetupAvailability,
} from "../services/autorecordService";
import { getChronoteDemo } from "../services/chronoteDemo";
import { config } from "../services/configService";
import {
  deferInteractionUpdate,
  sendInteractionNotice,
} from "../services/interactionResponseService";
import { getMeetingHistoryService } from "../services/meetingHistoryService";
import {
  autoRecordSetupId,
  isAutoRecordSetupMeeting,
  parseAutoRecordSetupId,
} from "../utils/autoRecordSetup";
import { checkBotPermissions } from "../utils/permissions";
import { buildPortalAutoRecordUrl } from "../utils/portalLinks";
import { waitForAbortable } from "../utils/waitForAbortable";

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

const unavailable =
  "This meeting is no longer available for auto-recording setup.";
type SetupInteraction = NonNullable<ReturnType<typeof parseAutoRecordSetupId>>;
type Respond = (
  content: string,
  components?: ActionRowBuilder<ButtonBuilder>[],
) => Promise<unknown>;
type Setup = { guildId: string; channelId: string; textChannelId: string };

async function acknowledgeSetup(
  interaction: ButtonInteraction,
  action: SetupInteraction["action"],
) {
  if (action === "open") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    return true;
  }
  if (interaction.message.flags.has(MessageFlags.Ephemeral)) {
    await deferInteractionUpdate(interaction);
    return true;
  }
  await interaction.reply({
    content: unavailable,
    flags: MessageFlags.Ephemeral,
  });
  return false;
}

async function loadSourceMeeting(
  interaction: ButtonInteraction,
  guild: Guild,
  { historyKey, textChannelId, action }: SetupInteraction,
) {
  const history = await getMeetingHistoryService(guild.id, historyKey);
  if (
    !history ||
    !isAutoRecordSetupMeeting(history) ||
    history.notesChannelId !== textChannelId ||
    interaction.channelId !== textChannelId
  )
    return;
  if (
    action === "open" &&
    (interaction.message.author.id !== interaction.client.user.id ||
      !history.notesMessageIds?.includes(interaction.message.id))
  )
    return;
  return history;
}

async function fetchSetupChannel(guild: Guild, channelId: string) {
  try {
    return await guild.channels.fetch(channelId, { force: true });
  } catch (error) {
    if (
      error instanceof DiscordAPIError &&
      error.code === RESTJSONErrorCodes.UnknownChannel
    )
      return null;
    throw error;
  }
}

async function loadSetupChannels(
  guild: Guild,
  member: GuildMember,
  voiceId: string,
  textChannelId: string,
) {
  const [voice, text, botMember, demo] = await Promise.all([
    fetchSetupChannel(guild, voiceId),
    fetchSetupChannel(guild, textChannelId),
    guild.members.fetchMe(),
    getChronoteDemo(),
  ]);
  if (
    voice?.type !== ChannelType.GuildVoice ||
    text?.type !== ChannelType.GuildText ||
    (demo?.guildId === guild.id && demo.voiceChannelId === voice.id) ||
    !voice.permissionsFor(member)?.has(PermissionsBitField.Flags.ViewChannel) ||
    !text
      .permissionsFor(member)
      ?.has([
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.ReadMessageHistory,
      ])
  )
    return;
  return { voice, text, botMember };
}

async function respondIfUnavailable(
  setup: Setup,
  respond: Respond,
  signal: AbortSignal,
) {
  const { guildId, channelId } = setup;
  const status = await getAutoRecordSetupAvailability(setup, signal);
  if (status === "available") return false;
  const active = status === "channel" || status === "server";
  await respond(
    active
      ? `Auto-recording is already enabled for <#${channelId}>.`
      : "Channel settings changed. Review them in the portal.",
    [manageRule(guildId, status === "channel" ? channelId : undefined)],
  );
  return true;
}

function previewSetup(setup: Setup, historyKey: string, respond: Respond) {
  const { channelId, textChannelId } = setup;
  const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(autoRecordSetupId("enable", historyKey, textChannelId))
      .setLabel("Enable auto-recording")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(autoRecordSetupId("cancel", historyKey, textChannelId))
      .setLabel("Cancel")
      .setStyle(ButtonStyle.Secondary),
  );
  return respond(
    `Chronote will automatically record future meetings in <#${channelId}> and set <#${textChannelId}> as the default notes channel for that voice channel.`,
    [buttons],
  );
}

async function confirmSetup(
  setup: Setup,
  member: GuildMember,
  respond: Respond,
  signal: AbortSignal,
) {
  const { guildId, channelId, textChannelId } = setup;
  if (await createChannelAutoRecord({ ...setup, userId: member.id }, signal)) {
    const portalHelp = member.permissions.has(
      PermissionsBitField.Flags.ManageGuild,
    )
      ? ""
      : "\nThe portal editor requires Manage Server. You can also manage auto-recording with `/autorecord`.";
    await respond(
      `Auto-recording is enabled for <#${channelId}>. Notes will go to <#${textChannelId}>.${portalHelp}`,
      [manageRule(guildId, channelId)],
    );
  } else if (!(await respondIfUnavailable(setup, respond, signal))) {
    await respond("Channel settings changed. Review them in the portal.", [
      manageRule(guildId),
    ]);
  }
}

export async function handleAutoRecordSetupButton(
  interaction: ButtonInteraction,
  shutdownSignal?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(15_000);
  const signal = shutdownSignal
    ? AbortSignal.any([shutdownSignal, timeout])
    : timeout;
  const parsed = parseAutoRecordSetupId(interaction.customId);
  const guild = interaction.guild;
  if (
    !parsed ||
    !guild ||
    !(await waitForAbortable(signal, () =>
      acknowledgeSetup(interaction, parsed.action),
    ))
  )
    return;
  const respond: Respond = (content, components = []) =>
    waitForAbortable(signal, () =>
      interaction.editReply({
        content,
        components,
        allowedMentions: { parse: [] },
      }),
    );

  if (parsed.action === "cancel") {
    await respond("Auto-recording setup cancelled.");
    return;
  }

  try {
    const member = await waitForAbortable(signal, () =>
      guild.members.fetch({ user: interaction.user.id, force: true }),
    );
    if (!member.permissions.has(PermissionsBitField.Flags.ManageChannels)) {
      await respond(
        "You need the Manage Channels permission to set up auto-recording.",
      );
      return;
    }
    const history = await waitForAbortable(signal, () =>
      loadSourceMeeting(interaction, guild, parsed),
    );
    if (!history) {
      await respond(unavailable);
      return;
    }
    const channels = await waitForAbortable(signal, () =>
      loadSetupChannels(guild, member, history.channelId, parsed.textChannelId),
    );
    if (!channels) {
      await respond(unavailable);
      return;
    }
    const { voice, text, botMember } = channels;
    const setup = {
      guildId: guild.id,
      channelId: voice.id,
      textChannelId: text.id,
    };
    if (await respondIfUnavailable(setup, respond, signal)) return;
    const permissions = checkBotPermissions(voice, text, botMember);
    if (!permissions.success) {
      await respond(
        `I can't enable auto-recording yet. ${permissions.errorMessage}`,
      );
      return;
    }
    if (parsed.action === "open") {
      await previewSetup(setup, parsed.historyKey, respond);
      return;
    }
    await confirmSetup(setup, member, respond, signal);
  } catch (error) {
    if (shutdownSignal?.aborted) throw error;
    if (timeout.aborted) {
      await sendInteractionNotice(interaction, {
        content:
          "Auto-recording setup timed out. Try again from the meeting notes.",
        ephemeral: true,
      });
      return;
    }
    console.warn("Could not set up auto-recording from meeting notes", error);
    await respond(
      "Could not complete auto-recording setup. Try again from the meeting notes.",
    );
  }
}
