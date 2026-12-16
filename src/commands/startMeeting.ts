import {
  recordDiscordStartResult,
  type StartBlock,
  rejectedStartResult,
} from "../services/meetingStartAnalytics";
import { buildPortalMeetingUrl } from "../utils/portalLinks";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChatInputCommandInteraction,
  Client,
  EmbedBuilder,
  Guild,
  GuildMember,
  type Message,
  PermissionsBitField,
  TextChannel,
  User,
  UserContextMenuCommandInteraction,
  VoiceBasedChannel,
} from "discord.js";
import {
  deleteMeeting,
  getMeeting,
  hasMeeting,
  initializeMeeting,
} from "../meetings";
import { randomUUID } from "node:crypto";
import { getChronoteDemo, guidedDemoContext } from "../services/chronoteDemo";
import {
  buildAutoRecordPermissionChannelMessage,
  buildAutoRecordPermissionDmMessage,
  canBotSendMessages,
  checkBotPermissions,
  getMissingMeetingTextChannelPermissions,
  getMissingVoiceChannelPermissions,
} from "../utils/permissions";
import { handleEndMeetingOther } from "./endMeeting";
import { parseTags } from "../utils/tags";
import { getGuildLimits } from "../services/subscriptionService";
import {
  encounterRecordingLimit,
  deliverRecordingLimitNotice,
  notifyRecordingLimit,
  type RecordingLimitNotice,
} from "../services/recordingLimitService";
import { resolveMeetingVoiceSettings } from "../services/meetingVoiceSettingsService";
import { config } from "../services/configService";
import {
  RecordingStartStoppedError,
  RecordingVoiceNotReadyError,
} from "../services/voiceSession";
import {
  getNextAvailableAt,
  getRollingUsageForGuild,
  getRollingWindowMs,
} from "../services/meetingUsageService";
import {
  MEETING_END_REASONS,
  MEETING_START_REASONS,
  type AutoRecordRule,
  type MeetingStartReason,
} from "../types/meetingLifecycle";
import type { MeetingData } from "../types/meeting-data";
import {
  getActiveMeetingLeaseForGuild,
  isLeaseActive,
} from "../services/meetingLease";
import { fetchGuildMember } from "../utils/guildMembers";
import type { ChatTtsSpeakerPrefixMode } from "../utils/ttsText";
import { resolveServerMeetingArtifactAccess } from "../services/meetingArtifactAccessService";
import {
  assertMemberCanAccessNotesChannel,
  resolveMeetingNotesChannel,
} from "../services/meetingNotesDestinationService";
import { closeMeeting } from "../services/meetingClose";
import { saveStartMessageId } from "../services/meetingStartMessage";

type GuildLimits = Awaited<ReturnType<typeof getGuildLimits>>["limits"];

type StartMeetingInteraction =
  ChatInputCommandInteraction | UserContextMenuCommandInteraction;

type StartMeetingOptions = {
  deferredEphemeralReply?: boolean;
  ephemeralErrors?: boolean;
};

type StartManualMeetingFromChannelsOptions = {
  startSignal?: AbortSignal;
  client: Client;
  guild: Guild;
  voiceChannel: VoiceBasedChannel;
  textChannel: TextChannel;
  creator: User;
  meetingContext?: string;
  tags?: string[];
  startReason?: MeetingStartReason;
  startTriggeredByUserId: string;
};

type StartManualMeetingFromChannelsResult =
  | { ok: true; meeting: MeetingData; liveMeetingUrl: string | null }
  | {
      ok: false;
      error: string;
      reason: StartBlock;
      recordingLimitNotice?: RecordingLimitNotice;
    };

const buildLiveMeetingUrl = (meeting: MeetingData) => {
  const { guildId, reservation } = meeting;
  if (reservation?.sessionMode !== "meeting") return null;
  const base = config.frontend.siteUrl?.replace(/\/$/, "");
  if (!base) {
    console.warn(
      `Cannot build live meeting URL for guild ${guildId} and meeting ${meeting.meetingId}: config.frontend.siteUrl is not configured.`,
    );
    return null;
  }
  return buildPortalMeetingUrl({
    baseUrl: base,
    guildId,
    meetingId: reservation.historyKey.channelId_timestamp,
  });
};

const buildLimitReachedMessage = (nextAvailableAtIso?: string | null) => {
  const nextLabel = nextAvailableAtIso
    ? `Try again after <t:${Math.floor(
        Date.parse(nextAvailableAtIso) / 1000,
      )}:R>.`
    : "Try again later.";
  return `Weekly meeting minutes limit reached for this plan. ${nextLabel}`;
};

const sendAutoRecordStartBlockedMessage = async (
  textChannel: TextChannel,
  message: string,
) => {
  try {
    await textChannel.send(message);
  } catch (error) {
    console.warn("Failed to send auto-record start failure message", {
      guildId: textChannel.guild.id,
      textChannelId: textChannel.id,
      error,
    });
  }
};

async function notifyAutoRecordChannelConflict(
  activeChannelId: string,
  voiceChannel: VoiceBasedChannel,
  textChannel: TextChannel,
) {
  // The gateway join and startup scan can race to start the same channel.
  if (activeChannelId === voiceChannel.id) return;
  await textChannel.send(
    `Cannot start auto-recording in **${voiceChannel.name}** - the bot is already recording in another channel.`,
  );
}

const fetchAutoRecordTriggerMember = async (
  guild: Guild,
  userId?: string,
): Promise<GuildMember | null> => {
  if (!userId) return null;
  const cached = guild.members.cache.get(userId);
  if (cached) return cached;

  try {
    return await guild.members.fetch(userId);
  } catch (error) {
    console.warn("Failed to fetch auto-record trigger member", {
      guildId: guild.id,
      userId,
      error,
    });
    return null;
  }
};

const notifyAutoRecordPermissionFailure = async (options: {
  voiceChannel: VoiceBasedChannel;
  textChannel: TextChannel;
  botMember: GuildMember;
  startTriggeredByUserId?: string;
}) => {
  const { voiceChannel, textChannel, botMember, startTriggeredByUserId } =
    options;
  const missingVoicePermissions = getMissingVoiceChannelPermissions(
    voiceChannel,
    botMember,
  );
  const missingTextPermissions = getMissingMeetingTextChannelPermissions(
    textChannel,
    botMember,
  );
  const summary = {
    voiceChannelName: voiceChannel.name,
    textChannelName: textChannel.name,
    missingVoicePermissions,
    missingTextPermissions,
  };

  if (canBotSendMessages(textChannel, botMember)) {
    await sendAutoRecordStartBlockedMessage(
      textChannel,
      buildAutoRecordPermissionChannelMessage(summary),
    );
    return;
  }

  const triggerMember = await fetchAutoRecordTriggerMember(
    voiceChannel.guild,
    startTriggeredByUserId,
  );
  if (!triggerMember) {
    console.warn("Cannot DM auto-record start failure without trigger member", {
      guildId: voiceChannel.guild.id,
      voiceChannelId: voiceChannel.id,
      textChannelId: textChannel.id,
      missingVoicePermissions,
      missingTextPermissions,
    });
    return;
  }

  const isAdmin = triggerMember.permissions.has(
    PermissionsBitField.Flags.ManageChannels,
  );
  try {
    await triggerMember.send(
      buildAutoRecordPermissionDmMessage({ ...summary, isAdmin }),
    );
  } catch (error) {
    console.warn("Failed to DM auto-record start failure", {
      guildId: voiceChannel.guild.id,
      voiceChannelId: voiceChannel.id,
      textChannelId: textChannel.id,
      userId: triggerMember.id,
      missingVoicePermissions,
      missingTextPermissions,
      error,
    });
  }
};

async function getLimitNotice(
  guildId: string,
  limits: GuildLimits,
  at: Date,
): Promise<{
  message: string;
  limitMinutes: number;
  usedMinutes: number;
} | null> {
  if (!limits.maxMeetingMinutesRolling) return null;
  const usage = await getRollingUsageForGuild(guildId, at);
  const limitSeconds = limits.maxMeetingMinutesRolling * 60;
  if (usage.usedSeconds < limitSeconds) return null;
  const windowStartMs = Date.parse(usage.windowStartIso);
  const nextAvailableAtIso = getNextAvailableAt(
    usage.meetings,
    windowStartMs,
    getRollingWindowMs(),
    limitSeconds,
    usage.nextUsageResetAtIso,
  );
  return {
    message: buildLimitReachedMessage(nextAvailableAtIso),
    limitMinutes: limits.maxMeetingMinutesRolling,
    usedMinutes: usage.usedSeconds / 60,
  };
}

const getMeetingRequestOptions = (interaction: StartMeetingInteraction) => {
  if (!interaction.isChatInputCommand()) {
    return {
      meetingContext: undefined,
      tags: undefined,
      explicitChannelId: undefined,
    };
  }
  const meetingContext = interaction.options.getString("context") || undefined;
  const rawTags = interaction.options.getString("tags") || undefined;
  return {
    meetingContext,
    explicitChannelId: interaction.options.getChannel("notes-channel")?.id,
    tags: rawTags ? parseTags(rawTags) : undefined,
  };
};

const replyStartMeetingError = async (
  interaction: StartMeetingInteraction,
  content: string,
) => {
  await interaction.editReply(content);
};

type GuildChannelResult =
  | {
      ok: true;
      guild: NonNullable<StartMeetingInteraction["guild"]>;
      invocationChannelId: string;
    }
  | { ok: false; error: string };

const resolveGuildChannels = (
  interaction: StartMeetingInteraction,
): GuildChannelResult => {
  const channel = interaction.channel;
  const guild = interaction.guild;
  if (!channel || !guild) {
    return { ok: false, error: "Unable to find the channel or guild." };
  }
  if (channel.isDMBased()) {
    return { ok: false, error: "Bot cannot be used within DMs." };
  }
  return {
    ok: true,
    guild,
    invocationChannelId: channel.id,
  };
};

const resolveBotMember = (
  guild: NonNullable<StartMeetingInteraction["guild"]>,
) => {
  const botId = guild.client.user?.id;
  if (!botId) return null;
  return guild.members.cache.get(botId) ?? null;
};

const ensureNoActiveMeeting = async (guildId: string) => {
  if (hasMeeting(guildId)) {
    const meeting = getMeeting(guildId);
    if (meeting && !meeting.finished) {
      return "A meeting is already active in this server.";
    }
    if (meeting) deleteMeeting(meeting);
  }

  const lease = await getActiveMeetingLeaseForGuild(guildId);
  if (lease && isLeaseActive(lease)) {
    return "A meeting is already active in this server.";
  }

  return null;
};

type VoiceChannelResult =
  { ok: true; voiceChannel: VoiceBasedChannel } | { ok: false; error: string };

const resolveMemberVoiceChannel = (member: GuildMember): VoiceChannelResult => {
  const voiceChannel = member.voice.channel;
  if (!voiceChannel) {
    return { ok: false, error: "You need to join a voice channel first!" };
  }
  return { ok: true, voiceChannel };
};

export async function startManualMeetingFromChannels({
  startSignal,
  client,
  guild,
  voiceChannel,
  textChannel,
  creator,
  meetingContext,
  tags,
  startReason = MEETING_START_REASONS.MANUAL_COMMAND,
  startTriggeredByUserId,
}: StartManualMeetingFromChannelsOptions): Promise<StartManualMeetingFromChannelsResult> {
  const guildId = guild.id;
  const meetingConflict = await ensureNoActiveMeeting(guildId);
  if (meetingConflict) {
    return { ok: false, error: meetingConflict, reason: "already_active" };
  }

  const at = new Date();
  const { limits, subscription } = await getGuildLimits(guildId, at);
  const limitNotice = await getLimitNotice(guildId, limits, at);
  if (limitNotice) {
    const recordingLimitNotice = await encounterRecordingLimit({
      ...limitNotice,
      guildId,
      userId: startTriggeredByUserId,
      limitType: "weekly_recording",
      limitSurface:
        startReason === MEETING_START_REASONS.MCP
          ? "mcp_start"
          : "manual_start",
      outcome: "blocked_start",
      resolved: { limits, subscription },
    });
    return {
      ok: false,
      reason: "weekly_limit",
      error: recordingLimitNotice.payload.content,
      recordingLimitNotice,
    };
  }

  const botMember = resolveBotMember(guild);
  if (!botMember) {
    return {
      ok: false,
      error: "Bot not found in guild.",
      reason: "bot_unavailable",
    };
  }

  const permissionCheck = checkBotPermissions(
    voiceChannel,
    textChannel,
    botMember,
  );
  if (!permissionCheck.success) {
    return {
      ok: false,
      reason: "bot_permissions",
      error: permissionCheck.errorMessage ?? "Missing bot permissions.",
    };
  }

  const {
    liveVoiceEnabled,
    liveVoiceCommandsEnabled,
    chatTtsEnabled,
    chatTtsVoice,
    chatTtsSpeakerPrefixMode,
    liveVoiceTtsVoice,
  } = await resolveMeetingVoiceSettings(guildId, voiceChannel.id, limits);

  const [artifactAccess, demo] = await Promise.all([
    resolveServerMeetingArtifactAccess(guildId),
    getChronoteDemo().catch(() => undefined),
  ]);
  const meetingId = randomUUID();
  startSignal?.throwIfAborted();
  const meeting = await initializeMeeting({
    startSignal,
    meetingId,
    voiceChannel,
    textChannel,
    guild,
    creator,
    transcribeMeeting: true,
    generateNotes: true,
    meetingContext,
    calibrationServer: demo?.guildId === guildId,
    initialInteraction: undefined,
    isAutoRecording: false,
    guidedDemo:
      demo?.guildId === guildId && demo.voiceChannelId === voiceChannel.id
        ? true
        : undefined,
    startReason,
    startTriggeredByUserId,
    tags,
    onTimeout: (meeting) => handleEndMeetingOther(client, meeting),
    onEndMeeting: (meeting) => handleEndMeetingOther(client, meeting),
    liveVoiceEnabled,
    liveVoiceCommandsEnabled,
    liveVoiceTtsVoice,
    chatTtsEnabled,
    chatTtsVoice,
    chatTtsSpeakerPrefixMode,
    maxMeetingDurationMs: limits.maxMeetingDurationMs,
    maxMeetingDurationPretty: limits.maxMeetingDurationPretty,
    subscriptionTier: subscription.tier,
  });

  return {
    ok: true,
    meeting,
    liveMeetingUrl: artifactAccess.transcriptAccessEnabled
      ? buildLiveMeetingUrl(meeting)
      : null,
  };
}

export function buildManualMeetingStartedMessage(
  meeting: MeetingData,
  liveMeetingUrl: string | null,
) {
  const embed = new EmbedBuilder()
    .setTitle("Meeting Started")
    .setDescription(
      `The meeting has started in **${meeting.voiceChannel.name}**.`,
    )
    .addFields({
      name: "Tip",
      value:
        'Right click the bot in voice and choose "Disconnect" to end the meeting.',
    })
    .setColor(0x00ae86)
    .setTimestamp();

  addCaptureStartedField(embed, meeting.captureStartedAt);
  if (meeting.meetingContext) {
    embed.addFields({
      name: "Meeting Context",
      value: meeting.meetingContext,
    });
  }

  const row = buildMeetingControlRow("End Meeting", liveMeetingUrl);
  return { embeds: [embed], components: [row] };
}

function buildMeetingControlRow(
  endLabel: string,
  liveMeetingUrl: string | null,
) {
  const endButton = new ButtonBuilder()
    .setCustomId("end_meeting")
    .setLabel(endLabel)
    .setStyle(ButtonStyle.Danger);

  const editTagsButton = new ButtonBuilder()
    .setCustomId("edit_tags")
    .setLabel("Edit Tags")
    .setStyle(ButtonStyle.Secondary);

  const liveMeetingButton = liveMeetingUrl
    ? new ButtonBuilder()
        .setLabel("Open meeting")
        .setStyle(ButtonStyle.Link)
        .setURL(liveMeetingUrl)
    : null;
  const components = [endButton, editTagsButton];
  if (liveMeetingButton) {
    components.push(liveMeetingButton);
  }
  return new ActionRowBuilder<ButtonBuilder>().addComponents(...components);
}

class RecordingStartNoticeSkippedError extends Error {}

function startPublicationFailureMessage(error: unknown, meeting: MeetingData) {
  return error instanceof RecordingStartNoticeSkippedError
    ? `${error.message} Any notes will appear in <#${meeting.textChannel.id}>.`
    : "Recording start or publication could not be confirmed. Check the notes channel before trying again. Chronote has started preserving the recording for recovery.";
}

export async function publishManualMeetingStartedMessage(
  meeting: MeetingData,
  liveMeetingUrl: string | null,
): Promise<Message<true>> {
  if (meeting.finishing || meeting.finished)
    throw new RecordingStartNoticeSkippedError(
      "Recording ended before Chronote could post the start message.",
    );
  if (meeting.ownershipSignal?.aborted)
    throw new RecordingStartNoticeSkippedError(
      "Chronote lost control of the recording before it could post the start message.",
    );
  try {
    const message = await meeting.textChannel.send(
      buildManualMeetingStartedMessage(meeting, liveMeetingUrl),
    );
    await recordStartMessage(meeting, message.id);
    return message;
  } catch (error) {
    console.warn("Failed to publish meeting start", {
      guildId: meeting.guildId,
      meetingId: meeting.meetingId,
      error,
    });
    await closeMeeting(meeting, {
      endReason: MEETING_END_REASONS.UNKNOWN,
      abnormal: true,
    });
    throw error;
  }
}

/**
 * Saves the start message id to the row, so whichever worker finishes the
 * meeting replaces that message and its End button. Best effort.
 */
export async function recordStartMessage(
  meeting: MeetingData,
  messageId: string,
): Promise<void> {
  meeting.startMessageId = messageId;
  await saveStartMessageId(meeting, messageId);
}

async function startFromDiscord(
  interaction: StartMeetingInteraction,
): Promise<StartManualMeetingFromChannelsResult> {
  const { meetingContext, tags, explicitChannelId } =
    getMeetingRequestOptions(interaction);
  const channelResult = resolveGuildChannels(interaction);
  if (!channelResult.ok) {
    return { ...channelResult, reason: "channel_unavailable" };
  }
  const { guild, invocationChannelId } = channelResult;
  const conflict = await ensureNoActiveMeeting(guild.id);
  if (conflict) {
    return { ok: false, error: conflict, reason: "already_active" };
  }
  const member = await fetchGuildMember(guild, interaction.user.id);
  if (!member) {
    return {
      ok: false,
      error: "Unable to find your server member profile.",
      reason: "profile_unavailable",
    };
  }
  const voiceResult = resolveMemberVoiceChannel(member);
  if (!voiceResult.ok) return { ...voiceResult, reason: "not_in_voice" };

  const { voiceChannel } = voiceResult;
  let textChannel: TextChannel;
  try {
    textChannel = await resolveMeetingNotesChannel({
      guild,
      voiceChannelId: voiceChannel.id,
      explicitChannelId,
      invocationChannelId,
    });
    assertMemberCanAccessNotesChannel(member, textChannel);
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "The notes channel is unavailable.",
      reason: "notes_destination",
    };
  }
  return startManualMeetingFromChannels({
    client: interaction.client,
    guild,
    voiceChannel,
    textChannel,
    creator: interaction.user,
    meetingContext,
    tags,
    startTriggeredByUserId: interaction.user.id,
  });
}

export async function handleRequestStartMeeting(
  interaction: StartMeetingInteraction,
  options?: StartMeetingOptions,
) {
  const entry = interaction.isChatInputCommand()
    ? "slash_command"
    : "context_menu";
  if (!options?.deferredEphemeralReply && !interaction.deferred) {
    try {
      await interaction.deferReply({ ephemeral: true });
    } catch (error) {
      recordDiscordStartResult(interaction, entry, {
        outcome: "failed",
        reason: "interaction_failed",
      });
      throw error;
    }
  }
  let startResult: StartManualMeetingFromChannelsResult;
  try {
    startResult = await startFromDiscord(interaction);
  } catch (error) {
    recordDiscordStartResult(interaction, entry, rejectedStartResult(error));
    console.warn("Failed to prepare or start meeting", {
      guildId: interaction.guildId,
      error,
    });
    await replyStartMeetingError(
      interaction,
      recordingStartFailureMessage(error),
    );
    return;
  }
  if (!startResult.ok) {
    recordDiscordStartResult(interaction, entry, {
      outcome: "blocked",
      reason: startResult.reason,
    });
    if (startResult.recordingLimitNotice) {
      const notice = startResult.recordingLimitNotice;
      await deliverRecordingLimitNotice(
        notice,
        () =>
          interaction.editReply({
            content: notice.payload.content,
            components: notice.payload.components,
            allowedMentions: notice.payload.allowedMentions,
          }),
        "edit",
      );
      return;
    }
    await replyStartMeetingError(interaction, startResult.error);
    return;
  }

  recordDiscordStartResult(interaction, entry, {
    outcome: "started",
    reason: "initialized",
  });
  const { meeting, liveMeetingUrl } = startResult;

  let message: Message<true>;
  try {
    message = await publishManualMeetingStartedMessage(meeting, liveMeetingUrl);
  } catch (error) {
    await replyStartMeetingError(
      interaction,
      startPublicationFailureMessage(error, meeting),
    );
    return;
  }
  try {
    await interaction.editReply({
      content: manualStartAcknowledgement(meeting),
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setLabel("View recording")
            .setStyle(ButtonStyle.Link)
            .setURL(message.url),
        ),
      ],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    console.warn("Failed to acknowledge meeting start", {
      guildId: meeting.guildId,
      meetingId: meeting.meetingId,
      error,
    });
  }
}

function recordingStartFailureMessage(error: unknown): string {
  if (error instanceof RecordingVoiceNotReadyError) return error.message;
  if (error instanceof RecordingStartStoppedError)
    return error.channelEmpty
      ? error.message
      : "The recording was stopped before it started.";
  return "Recording could not be started. Please try again.";
}

function guidedDemoStartMention(demo?: boolean, starterId?: string) {
  if (!demo || !starterId || !/^\d{17,20}$/.test(starterId)) return {};
  return {
    content: `<@${starterId}> Your Chronote demo recording has started.`,
    allowedMentions: { parse: [] as [], users: [starterId] },
  };
}

function manualStartAcknowledgement(meeting: MeetingData) {
  return `Recording started in **${meeting.voiceChannel.name}**. Controls and notes are in <#${meeting.textChannel.id}>.`;
}

function buildAutoStartEmbed(meeting: MeetingData, channelName: string) {
  const embed = new EmbedBuilder()
    .setTitle("🔴 Auto-Recording Started")
    .setDescription(`Auto-recording has started in **${channelName}**.`)
    .addFields({
      name: "Tip",
      value:
        'Right click Chronote in voice and choose "Stop recording" to end the meeting.',
    })
    .setColor(0xff0000)
    .setTimestamp();
  addCaptureStartedField(embed, meeting.captureStartedAt);
  return embed;
}

function addCaptureStartedField(embed: EmbedBuilder, captureStartedAt?: Date) {
  if (!captureStartedAt) return;
  embed.addFields({
    name: "Audio Capture Started",
    value: `<t:${Math.floor(captureStartedAt.getTime() / 1000)}:F>`,
  });
}

function canPublishAutoStart(meeting: MeetingData) {
  return (
    !meeting.finishing && !meeting.finished && !meeting.ownershipSignal?.aborted
  );
}

async function beginAutoCapture(
  options: Parameters<typeof initializeMeeting>[0],
): Promise<MeetingData | null> {
  const voiceChannelId = options.voiceChannel.id;
  if (autoVoiceRetryCooldown.has(voiceChannelId)) return null;
  try {
    return await initializeMeeting(options);
  } catch (error) {
    if (error instanceof RecordingStartStoppedError) return null;
    if (!(error instanceof RecordingVoiceNotReadyError)) throw error;
    startCooldown(autoVoiceRetryCooldown, voiceChannelId, 5_000);
    await notifyAutoVoiceNotReady(options.textChannel, error.message);
    return null;
  }
}

// Best-effort throttles on the current worker. Lease admission remains durable.
const autoVoiceRetryCooldown = new Set<string>();
const autoVoiceNoticeCooldown = new Set<string>();

function startCooldown(
  channels: Set<string>,
  channelId: string,
  durationMs: number,
) {
  channels.add(channelId);
  setTimeout(() => channels.delete(channelId), durationMs).unref?.();
}

async function notifyAutoVoiceNotReady(
  textChannel: TextChannel,
  message: string,
) {
  if (autoVoiceNoticeCooldown.has(textChannel.id)) return;
  startCooldown(autoVoiceNoticeCooldown, textChannel.id, 60_000);
  await sendAutoRecordStartBlockedMessage(textChannel, message);
}

export async function handleAutoStartMeeting(
  client: Client,
  voiceChannel: VoiceBasedChannel,
  textChannel: TextChannel,
  options: {
    assertAdmission?: () => Promise<void>;
    tags?: string[];
    liveVoiceEnabled?: boolean;
    liveVoiceCommandsEnabled?: boolean;
    liveVoiceTtsVoice?: string;
    chatTtsEnabled?: boolean;
    chatTtsVoice?: string;
    chatTtsSpeakerPrefixMode?: ChatTtsSpeakerPrefixMode;
    startReason?: MeetingStartReason;
    startTriggeredByUserId?: string;
    autoRecordRule?: AutoRecordRule;
    guidedDemo?: boolean;
  } = {},
) {
  const guildId = voiceChannel.guild.id;
  const botMember = voiceChannel.guild.members.cache.get(client.user!.id);
  await options.assertAdmission?.();
  if (!botMember) {
    await textChannel.send(
      `Cannot start auto-recording - bot not found in server.`,
    );
    return false;
  }

  const permissionCheck = checkBotPermissions(
    voiceChannel,
    textChannel,
    botMember,
  );

  if (!permissionCheck.success) {
    await notifyAutoRecordPermissionFailure({
      voiceChannel,
      textChannel,
      botMember,
      startTriggeredByUserId: options.startTriggeredByUserId,
    });
    return false;
  }

  const staleLease = await getActiveMeetingLeaseForGuild(guildId);
  if (staleLease && isLeaseActive(staleLease)) {
    return false;
  }
  const at = new Date();
  const { limits, subscription } = await getGuildLimits(guildId, at);
  const limitNotice = await getLimitNotice(guildId, limits, at);
  if (limitNotice) {
    await options.assertAdmission?.();
    await notifyRecordingLimit(
      {
        ...limitNotice,
        guildId,
        userId: options.startTriggeredByUserId,
        limitType: "weekly_recording",
        limitSurface: "auto_start",
        outcome: "blocked_start",
        resolved: { limits, subscription },
      },
      textChannel,
    );
    return false;
  }

  // Check if a meeting is already active
  if (hasMeeting(guildId)) {
    const meeting = getMeeting(guildId)!;
    if (!meeting.finished) {
      await notifyAutoRecordChannelConflict(
        meeting.voiceChannel.id,
        voiceChannel,
        textChannel,
      );
      return false;
    }
    // Clean up finished meeting
    deleteMeeting(meeting);
  }

  const meetingId = randomUUID();
  // Initialize the meeting using the core function
  const meeting = await beginAutoCapture({
    meetingId,
    voiceChannel,
    textChannel,
    guild: voiceChannel.guild,
    creator: client.user!,
    transcribeMeeting: true, // Always transcribe for auto-recordings
    generateNotes: true, // Always generate notes for auto-recordings
    initialInteraction: undefined, // No interaction for auto-recordings
    isAutoRecording: true,
    startReason: options.startReason,
    startTriggeredByUserId: options.startTriggeredByUserId,
    autoRecordRule: options.autoRecordRule,
    skipAutoRecordCancellation: options.guidedDemo,
    meetingContext: guidedDemoContext(options.guidedDemo),
    tags: options.tags,
    onTimeout: (meeting) => handleEndMeetingOther(client, meeting),
    onEndMeeting: (meeting) => handleEndMeetingOther(client, meeting),
    liveVoiceEnabled: options.liveVoiceEnabled,
    liveVoiceCommandsEnabled: options.liveVoiceCommandsEnabled,
    liveVoiceTtsVoice: options.liveVoiceTtsVoice,
    chatTtsEnabled: options.chatTtsEnabled,
    chatTtsVoice: options.chatTtsVoice,
    chatTtsSpeakerPrefixMode: options.chatTtsSpeakerPrefixMode,
    maxMeetingDurationMs: limits.maxMeetingDurationMs,
    maxMeetingDurationPretty: limits.maxMeetingDurationPretty,
    subscriptionTier: subscription.tier,
  });
  if (!meeting) return false;
  await publishAutoStarted(meeting, voiceChannel.name, textChannel, options);
  return true;
}

async function publishAutoStarted(
  meeting: MeetingData,
  channelName: string,
  textChannel: TextChannel,
  options: { guidedDemo?: boolean; startTriggeredByUserId?: string },
) {
  const embed = buildAutoStartEmbed(meeting, channelName);

  const artifactAccess = await resolveServerMeetingArtifactAccess(
    meeting.guildId,
  );
  const liveMeetingUrl = artifactAccess.transcriptAccessEnabled
    ? buildLiveMeetingUrl(meeting)
    : null;
  const row = buildMeetingControlRow("End Recording", liveMeetingUrl);

  if (!canPublishAutoStart(meeting)) return;
  const message = await textChannel.send({
    embeds: [embed],
    components: [row],
    ...guidedDemoStartMention(
      options.guidedDemo,
      options.startTriggeredByUserId,
    ),
  });
  await recordStartMessage(meeting, message.id);
}
