import {
  ChannelType,
  type Client,
  SlashCommandBuilder,
  type SlashCommandChannelOption,
  type SlashCommandStringOption,
} from "discord.js";
import { Routes } from "discord-api-types/v10";
import { config } from "./services/configService";
import { billingCommand } from "./commands/billing";
import { TTS_VOICE_OPTIONS } from "./utils/ttsVoices";
import { USER_CHAT_TTS_SPEAKER_PREFIX_MODE_OPTIONS } from "./utils/ttsText";
import {
  MAX_TTS_VOLUME_PERCENT,
  MIN_TTS_VOLUME_PERCENT,
} from "./utils/ttsVolume";
import { dismissAutoRecordCommand } from "./commands/dismissAutoRecord";
import { startMeetingContextCommand } from "./commands/startMeetingContextMenu";

const TTS_VOICE_CHOICES = [
  { name: "Default (server)", value: "default" },
  ...TTS_VOICE_OPTIONS.map(({ label, value }) => ({
    name: label,
    value,
  })),
];
const TTS_PREFIX_MODE_CHOICES = USER_CHAT_TTS_SPEAKER_PREFIX_MODE_OPTIONS.map(
  ({ label, value }) => ({
    name: label,
    value,
  }),
);

function autoRecordTextChannel(option: SlashCommandChannelOption) {
  return option
    .setName("text-channel")
    .setDescription("The text channel to send meeting notifications")
    .addChannelTypes(ChannelType.GuildText)
    .setRequired(true);
}

function autoRecordTags(option: SlashCommandStringOption) {
  return option
    .setName("tags")
    .setDescription("Optional comma-separated tags to apply")
    .setRequired(false)
    .setMaxLength(500);
}

export async function setupApplicationCommands(
  client: Client,
  clientId: string,
) {
  const commands = [
    new SlashCommandBuilder()
      .setName("startmeeting")
      .setDescription("Record a meeting with voice and chat logs.")
      .addStringOption((option) =>
        option
          .setName("context")
          .setDescription(
            'Optional context about this meeting (e.g., "Sprint planning for Q1 features")',
          )
          .setRequired(false)
          .setMaxLength(500),
      )
      .addStringOption((option) =>
        option
          .setName("tags")
          .setDescription("Optional comma-separated tags for this meeting")
          .setRequired(false)
          .setMaxLength(500),
      )
      .addChannelOption((option) =>
        option
          .setName("notes-channel")
          .setDescription(
            "Text channel for this recording's controls and notes",
          )
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(false),
      ),
    new SlashCommandBuilder()
      .setName("autorecord")
      .setDescription("Configure automatic recording for voice channels")
      .addSubcommand((subcommand) =>
        subcommand
          .setName("enable")
          .setDescription("Enable auto-recording for a specific voice channel")
          .addChannelOption((option) =>
            option
              .setName("voice-channel")
              .setDescription("The voice channel to auto-record")
              .addChannelTypes(ChannelType.GuildVoice)
              .setRequired(true),
          )
          .addChannelOption(autoRecordTextChannel)
          .addStringOption(autoRecordTags),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("disable")
          .setDescription("Disable auto-recording for a specific voice channel")
          .addChannelOption((option) =>
            option
              .setName("voice-channel")
              .setDescription("The voice channel to stop auto-recording")
              .addChannelTypes(ChannelType.GuildVoice)
              .setRequired(true),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("enable-all")
          .setDescription("Enable auto-recording for all voice channels")
          .addChannelOption(autoRecordTextChannel)
          .addStringOption(autoRecordTags),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("disable-all")
          .setDescription("Disable auto-recording for all voice channels"),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("list")
          .setDescription("List all auto-record settings for this server"),
      ),
    new SlashCommandBuilder()
      .setName("ask")
      .setDescription("Ask about past meetings")
      .addStringOption((option) =>
        option
          .setName("question")
          .setDescription("Your question")
          .setRequired(true),
      )
      .addStringOption((option) =>
        option
          .setName("tags")
          .setDescription("Optional comma-separated tags to filter meetings")
          .setRequired(false)
          .setMaxLength(500),
      )
      .addStringOption((option) =>
        option
          .setName("scope")
          .setDescription("Search scope")
          .addChoices(
            { name: "Guild (default)", value: "guild" },
            { name: "Channel only", value: "channel" },
          )
          .setRequired(false),
      ),
    new SlashCommandBuilder()
      .setName("tts")
      .setDescription("Control chat-to-speech preferences and automation")
      .addSubcommand((subcommand) =>
        subcommand
          .setName("disable")
          .setDescription("Do not speak your chat messages in meetings"),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("enable")
          .setDescription("Allow your chat messages to be spoken in meetings"),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("voice")
          .setDescription("Set your chat-to-speech voice for this server")
          .addStringOption((option) =>
            option
              .setName("voice")
              .setDescription('Voice name (or "default" to reset)')
              .setRequired(true)
              .setMaxLength(32)
              .addChoices(...TTS_VOICE_CHOICES),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("prefix")
          .setDescription("Set whether TTS says your name before messages")
          .addStringOption((option) =>
            option
              .setName("mode")
              .setDescription("Speaker-name prefix behavior")
              .setRequired(true)
              .addChoices(...TTS_PREFIX_MODE_CHOICES),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("nickname")
          .setDescription("Set your spoken TTS name for this server")
          .addStringOption((option) =>
            option
              .setName("name")
              .setDescription("Name Chronote should say for you")
              .setRequired(true)
              .setMaxLength(64),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("clear-nickname")
          .setDescription("Use your Discord display name for TTS again"),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("volume")
          .setDescription("Set your chat-to-speech volume for this server")
          .addIntegerOption((option) =>
            option
              .setName("percent")
              .setDescription("Volume percent, 100 resets to default")
              .setRequired(true)
              .setMinValue(MIN_TTS_VOLUME_PERCENT)
              .setMaxValue(MAX_TTS_VOLUME_PERCENT),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("enable-channel")
          .setDescription("Enable automatic chat-to-speech for a voice channel")
          .addChannelOption((option) =>
            option
              .setName("voice-channel")
              .setDescription("Voice channel where TTS should auto-start")
              .addChannelTypes(ChannelType.GuildVoice)
              .setRequired(true),
          )
          .addChannelOption((option) =>
            option
              .setName("text-channel")
              .setDescription("Text channel for TTS status messages")
              .addChannelTypes(ChannelType.GuildText)
              .setRequired(true),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("disable-channel")
          .setDescription(
            "Disable automatic chat-to-speech for a voice channel",
          )
          .addChannelOption((option) =>
            option
              .setName("voice-channel")
              .setDescription("Voice channel to disable TTS for")
              .addChannelTypes(ChannelType.GuildVoice)
              .setRequired(true),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("stop")
          .setDescription("Stop current bot playback and clear the queue"),
      ),
    new SlashCommandBuilder()
      .setName("whois")
      .setDescription("Show how Chronote will identify someone in TTS")
      .addUserOption((option) =>
        option
          .setName("user")
          .setDescription("User to inspect, defaults to you")
          .setRequired(false),
      ),
    new SlashCommandBuilder()
      .setName("leave")
      .setDescription("Disconnect Chronote from the current voice session")
      .addBooleanOption((option) =>
        option
          .setName("confirm")
          .setDescription("Required to end an active recorded meeting")
          .setRequired(false),
      ),
    new SlashCommandBuilder()
      .setName("say")
      .setDescription("Speak a message aloud in the meeting voice channel")
      .addStringOption((option) => {
        option
          .setName("message")
          .setDescription("Message to speak aloud")
          .setRequired(true);
        const maxLength = config.chatTts.maxChars;
        if (maxLength > 0 && maxLength <= 6000) {
          option.setMaxLength(maxLength);
        }
        return option;
      }),
    billingCommand,
    new SlashCommandBuilder()
      .setName("context")
      .setDescription(
        "Manage context settings for better meeting understanding",
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("set-server")
          .setDescription("Set server-wide context for all meetings")
          .addStringOption((option) =>
            option
              .setName("context")
              .setDescription(
                "Context/instructions for the server (max 2000 chars)",
              )
              .setRequired(true)
              .setMaxLength(2000),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("set-channel")
          .setDescription("Set context for a specific voice channel")
          .addChannelOption((option) =>
            option
              .setName("channel")
              .setDescription("The voice channel to set context for")
              .addChannelTypes(ChannelType.GuildVoice)
              .setRequired(true),
          )
          .addStringOption((option) =>
            option
              .setName("context")
              .setDescription(
                "Context/instructions for the channel (max 2000 chars)",
              )
              .setRequired(true)
              .setMaxLength(2000),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("view")
          .setDescription("View current context settings")
          .addChannelOption((option) =>
            option
              .setName("channel")
              .setDescription("Optional: View context for a specific channel")
              .addChannelTypes(ChannelType.GuildVoice)
              .setRequired(false),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("clear-server")
          .setDescription("Clear server-wide context"),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("clear-channel")
          .setDescription("Clear context for a specific channel")
          .addChannelOption((option) =>
            option
              .setName("channel")
              .setDescription("The voice channel to clear context for")
              .addChannelTypes(ChannelType.GuildVoice)
              .setRequired(true),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("list")
          .setDescription("List all contexts in this server"),
      ),
    new SlashCommandBuilder()
      .setName("dictionary")
      .setDescription("Manage dictionary terms for better transcription")
      .addSubcommand((subcommand) =>
        subcommand
          .setName("list")
          .setDescription("List dictionary entries for this server"),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("add")
          .setDescription("Add or update a dictionary entry")
          .addStringOption((option) =>
            option
              .setName("term")
              .setDescription("Word or phrase to capture")
              .setRequired(true)
              .setMaxLength(80),
          )
          .addStringOption((option) =>
            option
              .setName("definition")
              .setDescription("Optional definition or explanation")
              .setRequired(false)
              .setMaxLength(400),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("remove")
          .setDescription("Remove a dictionary entry")
          .addStringOption((option) =>
            option
              .setName("term")
              .setDescription("Term to remove")
              .setRequired(true)
              .setMaxLength(80),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("clear")
          .setDescription("Remove all dictionary entries for this server"),
      ),
    dismissAutoRecordCommand,
    startMeetingContextCommand,
    new SlashCommandBuilder()
      .setName("feedback")
      .setDescription("Send feedback, report a bug, or suggest a feature"),
  ];

  const commandPayload = commands.map((command) => command.toJSON());

  try {
    console.log("Started refreshing application (/) commands.");

    await client.rest.put(Routes.applicationCommands(clientId), {
      body: commandPayload,
    });

    console.log("Successfully reloaded application (/) commands.");
  } catch (error) {
    console.error(error);
  }
}
