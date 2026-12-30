import {
  resolveInteractionKind,
  tryClaimInteraction,
} from "./botInteractionAdmission";
import { registerNotionMutationTracker } from "./services/notionOperationLifetime";
import { waitForGuildInstaller } from "./services/guildInstallerOnboardingService";
import { getActiveMeetingLease } from "./db";
import { startMeetingControlCommandWorker } from "./services/meetingControlWorkerService";
import { isShuttingDown, operationSignal } from "./services/shutdownSignal";
import { isEligible } from "./services/workerRegistry";
import {
  ButtonInteraction,
  ChatInputCommandInteraction,
  Client,
  GatewayIntentBits,
  Guild,
  ModalSubmitInteraction,
  Partials,
  RepliableInteraction,
  ChannelSelectMenuInteraction,
  Events,
} from "discord.js";
import { getMeeting, getStartingMeetingId } from "./meetings";
import { stopStartingSession } from "./botStartingSessionStop";
import {
  END_MEETING_BUTTON_ID,
  GENERATE_IMAGE_BUTTON_ID,
  replyRecordingEnded,
  resolveInteractionScope,
} from "./botInteractionScope";
import { getRuntimeInstanceId } from "./services/runtimeInstanceService";
import { LIFECYCLE } from "./services/lifecycleTiming";
import { isLeaseActive } from "./services/meetingLease";
import { claimInteractionReceipt } from "./services/interactionIdempotencyService";
import { handleRequestStartMeeting } from "./commands/startMeeting";
import { meetingNotesButtonHandlers } from "./commands/meetingNotesButtons";
import { handleAutoRecordCommand } from "./commands/autorecord";
import { handleContextCommand } from "./commands/context";
import { handleEndMeetingButton } from "./commands/endMeeting";
import { generateAndSendImage } from "./commands/generateImage";
import {
  handleNotesCorrectionModal,
  isNotesCorrectionModal,
} from "./commands/notesCorrections";
import {
  handleSummaryFeedbackDown,
  handleSummaryFeedbackModal,
  handleSummaryFeedbackUp,
  isSummaryFeedbackDown,
  isSummaryFeedbackModal,
  isSummaryFeedbackUp,
} from "./commands/summaryFeedback";
import {
  handleAskFeedbackDown,
  handleAskFeedbackModal,
  handleAskFeedbackUp,
  isAskFeedbackDown,
  isAskFeedbackModal,
  isAskFeedbackUp,
} from "./commands/askFeedback";
import {
  handleFeedbackCommand,
  handleContactFeedbackModal,
  isContactFeedbackModal,
} from "./commands/contactFeedback";
import { config } from "./services/configService";
import { startChronoteAboutRefresh } from "./services/chronoteAboutService";
import {
  handleEditTagsButton,
  handleEditTagsModal,
  isEditTagsButton,
  isEditTagsModal,
  handleEditTagsHistoryButton,
  handleEditTagsHistoryModal,
  isEditTagsHistoryButton,
  isEditTagsHistoryModal,
} from "./commands/tags";
import {
  handleRenameMeetingButton,
  handleRenameMeetingModal,
  isRenameMeetingButton,
  isRenameMeetingModal,
} from "./commands/meetingName";
import { handleAskCommand } from "./commands/ask";
import { handleDictionaryCommand } from "./commands/dictionary";
import { handleBillingCommand } from "./commands/billing";
import { handleSayCommand } from "./commands/say";
import { handleTtsCommand, handleWhoisCommand } from "./commands/tts";
import { handleLeaveCommand } from "./commands/leave";
import {
  invalidateDiscordBotGuildsCache,
  invalidateDiscordGuildCache,
  invalidateDiscordUserCache,
} from "./services/discordCacheService";
import { buildFirstMeetingInstallerMessage } from "./utils/firstMeetingGuide";
import {
  handleOnboardButtonInteraction,
  handleOnboardChannelSelect,
  handleOnboardCommand,
  handleOnboardModalSubmit,
  isOnboardButton,
  isOnboardChannelSelect,
  isOnboardModal,
} from "./commands/onboard";
import { removeGuildInstaller } from "./services/guildInstallerService";
import { captureEvent } from "./services/analyticsService";
import {
  RESPONSE_TIME_EVENT,
  startResponseTimer,
} from "./utils/responseTiming";
import { setDiscordClient } from "./services/discordClientAccessor";
import {
  DISMISS_AUTORECORD_COMMAND_NAME,
  handleDismissAutoRecord,
} from "./commands/dismissAutoRecord";
import {
  START_MEETING_CONTEXT_COMMAND_NAME,
  handleStartMeetingContextCommand,
} from "./commands/startMeetingContextMenu";
import { sendInteractionNotice } from "./services/interactionResponseService";
import {
  handleVoiceStateUpdate,
  reevaluateOccupiedVoiceChannels,
} from "./botVoiceState";
import { setupApplicationCommands } from "./botApplicationCommands";

const TOKEN = config.discord.botToken;
const CLIENT_ID = config.discord.clientId;
const client: Client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Channel, Partials.User],
});

const invalidateGuildCache = async (guildId: string, label: string) => {
  try {
    await invalidateDiscordGuildCache(guildId);
  } catch (error) {
    console.warn(`${label} cache invalidation failed`, { guildId, error });
  }
};

const invalidateUserCache = async (userId: string, label: string) => {
  try {
    await invalidateDiscordUserCache(userId);
  } catch (error) {
    console.warn(`${label} cache invalidation failed`, { userId, error });
  }
};

const invalidateBotGuildCache = async (label: string) => {
  try {
    await invalidateDiscordBotGuildsCache();
  } catch (error) {
    console.warn(`${label} cache invalidation failed`, error);
  }
};

/**
 * A guild joined moments ago carries a joinedTimestamp of roughly now, so
 * anything inside the window is treated as a real install.
 *
 * Availability after an outage never reaches this handler: discord.js emits
 * `guildCreate` only for a guild that is not already cached, and a cached
 * guild returning emits `guildAvailable` instead. What the window filters is
 * a create re-emitted for a guild joined longer ago than it. A re-emission
 * inside the window would still be counted, so this narrows double counting
 * rather than preventing it; real idempotency would need the install to be
 * recorded somewhere durable.
 */
const FRESH_GUILD_JOIN_WINDOW_MS = 60_000;

const isFreshGuildJoin = (guild: Guild): boolean =>
  Date.now() - guild.joinedTimestamp < FRESH_GUILD_JOIN_WINDOW_MS;

const MS_PER_MINUTE = 60_000;

/** The cached guild still carries when this install began, which every worker sees alike; the minute is a fallback. */
const guildRemovalKey = (guild: Guild): number =>
  Number.isFinite(guild.joinedTimestamp)
    ? guild.joinedTimestamp
    : Math.floor(Date.now() / MS_PER_MINUTE);

/**
 * Every worker receives the same guild event. Each eligible worker refreshes
 * its own caches; only the one that claims the receipt sends the onboarding
 * message, writes the cleanup and captures the analytics event.
 */
async function runClaimedGuildEvent(
  guild: Guild,
  label: "guildCreate" | "guildDelete",
  receiptId: string,
  run: () => Promise<void>,
) {
  if (!isEligible()) return;
  await invalidateBotGuildCache(label);
  await invalidateGuildCache(guild.id, label);
  try {
    const claimed = await claimInteractionReceipt({
      interactionId: receiptId,
      interactionKind: label,
      guildId: guild.id,
      signal: AbortSignal.timeout(LIFECYCLE.guildEventReceiptClaimMs),
    });
    if (claimed) await run();
  } catch (error) {
    console.warn("Guild event side effects failed", { label, error });
  }
}

const commandHandlers: Record<
  string,
  (interaction: ChatInputCommandInteraction) => Promise<void>
> = {
  autorecord: handleAutoRecordCommand,
  ask: handleAskCommand,
  dictionary: handleDictionaryCommand,
  context: handleContextCommand,
  billing: handleBillingCommand,
  say: handleSayCommand,
  tts: handleTtsCommand,
  whois: handleWhoisCommand,
  feedback: handleFeedbackCommand,
};

const handleCommandInteraction = async (
  interaction: ChatInputCommandInteraction,
  signal?: AbortSignal,
) => {
  const { commandName } = interaction;
  signal?.throwIfAborted();
  if (commandName === "leave") {
    await handleLeaveCommand(client, interaction, signal);
    return;
  }
  if (commandName === "startmeeting") {
    await handleRequestStartMeeting(interaction);
    return;
  }
  if (commandName === "onboard") {
    await handleOnboardCommand(interaction);
    return;
  }
  const handler = commandHandlers[commandName];
  if (handler) {
    await handler(interaction);
  }
};

const modalHandlers: Array<{
  matches: (customId: string) => boolean;
  handle: (
    interaction: ModalSubmitInteraction,
    signal?: AbortSignal,
  ) => Promise<void>;
}> = [
  {
    matches: isAskFeedbackModal,
    handle: handleAskFeedbackModal,
  },
  {
    matches: isSummaryFeedbackModal,
    handle: handleSummaryFeedbackModal,
  },
  {
    matches: isContactFeedbackModal,
    handle: handleContactFeedbackModal,
  },
  {
    matches: isNotesCorrectionModal,
    handle: handleNotesCorrectionModal,
  },
  {
    matches: isEditTagsModal,
    handle: handleEditTagsModal,
  },
  {
    matches: isEditTagsHistoryModal,
    handle: handleEditTagsHistoryModal,
  },
  {
    matches: isRenameMeetingModal,
    handle: handleRenameMeetingModal,
  },
  {
    matches: isOnboardModal,
    handle: handleOnboardModalSubmit,
  },
];

const handleModalInteraction = async (
  interaction: ModalSubmitInteraction,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  for (const entry of modalHandlers) {
    if (!entry.matches(interaction.customId)) continue;
    await entry.handle(interaction, signal);
    return;
  }
};

const buttonHandlers: Array<{
  matches: (customId: string) => boolean;
  handle: (
    interaction: ButtonInteraction,
    signal?: AbortSignal,
  ) => Promise<void>;
}> = [
  {
    matches: isAskFeedbackUp,
    handle: handleAskFeedbackUp,
  },
  {
    matches: isAskFeedbackDown,
    handle: handleAskFeedbackDown,
  },
  {
    matches: isSummaryFeedbackUp,
    handle: handleSummaryFeedbackUp,
  },
  {
    matches: isSummaryFeedbackDown,
    handle: handleSummaryFeedbackDown,
  },
  ...meetingNotesButtonHandlers,
  {
    matches: isEditTagsButton,
    handle: handleEditTagsButton,
  },
  {
    matches: isEditTagsHistoryButton,
    handle: handleEditTagsHistoryButton,
  },
  {
    matches: isRenameMeetingButton,
    handle: handleRenameMeetingButton,
  },
  {
    matches: isOnboardButton,
    handle: handleOnboardButtonInteraction,
  },
];

const handleButtonInteraction = async (
  interaction: ButtonInteraction,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  for (const entry of buttonHandlers) {
    if (!entry.matches(interaction.customId)) continue;
    await entry.handle(interaction, signal);
    return;
  }

  if (interaction.customId === END_MEETING_BUTTON_ID) {
    await handleEndMeetingButton(client, interaction);
    return;
  }
  if (interaction.customId === GENERATE_IMAGE_BUTTON_ID) {
    await generateAndSendImage(interaction, signal);
  }
};

const handleChannelSelectInteraction = async (
  interaction: ChannelSelectMenuInteraction,
) => {
  if (!isOnboardChannelSelect(interaction.customId)) return;
  await handleOnboardChannelSelect(interaction);
};

const handleInteractionCreate = async (
  interaction: RepliableInteraction,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  if (interaction.isChatInputCommand()) {
    await handleCommandInteraction(interaction, signal);
    return;
  }
  if (interaction.isUserContextMenuCommand()) {
    if (interaction.commandName === START_MEETING_CONTEXT_COMMAND_NAME) {
      await handleStartMeetingContextCommand(client, interaction);
      return;
    }
    if (interaction.commandName === DISMISS_AUTORECORD_COMMAND_NAME) {
      await handleDismissAutoRecord(client, interaction, signal);
      return;
    }
    await interaction.reply({
      content: "Unknown context menu command.",
      ephemeral: true,
    });
    return;
  }
  if (interaction.isModalSubmit()) {
    await handleModalInteraction(interaction, signal);
    return;
  }
  if (interaction.isButton()) {
    await handleButtonInteraction(interaction, signal);
    return;
  }
  if (interaction.isChannelSelectMenu()) {
    await handleChannelSelectInteraction(interaction);
  }
};

export async function setupBot() {
  if (!TOKEN || !CLIENT_ID) {
    throw new Error(
      "Bot token or client ID is not defined in the environment variables",
    );
  }

  client.once(Events.ClientReady, () => {
    console.log(`Logged in as ${client.user?.tag}!`);
    setDiscordClient(client);

    client.on("voiceStateUpdate", (oldState, newState) => {
      void handleVoiceStateUpdate(client, oldState, newState).catch(() => {
        const meeting = getMeeting(newState.guild.id);
        console.warn("Voice state operation failed:", {
          stage: "voice-state-update",
          ...(meeting ? { meetingId: meeting.meetingId } : {}),
        });
      });
    });
  });

  client.on("guildCreate", async (guild) => {
    await runClaimedGuildEvent(
      guild,
      "guildCreate",
      `guild-install:${guild.id}:${guild.joinedTimestamp}`,
      async () => {
        // Narrowed to recent joins, which drops a create re-emitted for a guild
        // joined longer ago. See isFreshGuildJoin for the limits of that.
        if (isFreshGuildJoin(guild)) {
          captureEvent("server_installed", {
            guildId: guild.id,
            properties: { guild_count: client.guilds.cache.size },
          });
        }

        if (!config.server.onboardingEnabled) {
          return;
        }
        try {
          const installer = await waitForGuildInstaller(
            guild.id,
            guild.joinedTimestamp,
          );
          const dmTarget =
            installer?.installerId &&
            (await client.users.fetch(installer.installerId).catch(() => null));
          const recipient = dmTarget ?? (await guild.fetchOwner());
          if (recipient) {
            const targetUser = "user" in recipient ? recipient.user : recipient;
            await targetUser.send(
              buildFirstMeetingInstallerMessage({
                guildId: guild.id,
                serverName: guild.name,
                siteUrl: config.frontend.siteUrl,
              }),
            );
          }
        } catch (err) {
          console.warn("Could not DM installer/owner on join", err);
        }
      },
    );
  });

  client.on("guildDelete", async (guild) => {
    await runClaimedGuildEvent(
      guild,
      "guildDelete",
      `guild-remove:${guild.id}:${guildRemovalKey(guild)}`,
      async () => {
        const removedAt = new Date().toISOString();
        try {
          await removeGuildInstaller(guild.id, removedAt);
        } catch (error) {
          console.warn("Could not clear installer on guild removal", error);
        }
        // Safe to trust: the gateway flags outages with `unavailable` and
        // discord.js routes those to guildUnavailable instead of here.
        captureEvent("server_removed", {
          guildId: guild.id,
          properties: { guild_count: client.guilds.cache.size },
        });
      },
    );
  });

  client.on("guildUpdate", async (_oldGuild, newGuild) => {
    await invalidateGuildCache(newGuild.id, "guildUpdate");
  });

  client.on("channelCreate", async (channel) => {
    const guildId = channel.guild?.id;
    if (!guildId) return;
    await invalidateGuildCache(guildId, "channelCreate");
  });

  client.on("channelUpdate", async (_oldChannel, newChannel) => {
    if (newChannel.isDMBased()) return;
    await invalidateGuildCache(newChannel.guild.id, "channelUpdate");
  });

  client.on("channelDelete", async (channel) => {
    if (channel.isDMBased()) return;
    await invalidateGuildCache(channel.guild.id, "channelDelete");
  });

  client.on("roleCreate", async (role) => {
    await invalidateGuildCache(role.guild.id, "roleCreate");
  });

  client.on("roleUpdate", async (_oldRole, newRole) => {
    await invalidateGuildCache(newRole.guild.id, "roleUpdate");
  });

  client.on("roleDelete", async (role) => {
    await invalidateGuildCache(role.guild.id, "roleDelete");
  });

  client.on("guildMemberAdd", async (member) => {
    await invalidateUserCache(member.id, "guildMemberAdd");
    await invalidateGuildCache(member.guild.id, "guildMemberAdd");
  });

  client.on("guildMemberRemove", async (member) => {
    await invalidateUserCache(member.id, "guildMemberRemove");
    await invalidateGuildCache(member.guild.id, "guildMemberRemove");
  });

  client.on("guildMemberUpdate", async (_oldMember, newMember) => {
    await invalidateUserCache(newMember.id, "guildMemberUpdate");
    await invalidateGuildCache(newMember.guild.id, "guildMemberUpdate");
  });

  client.on("interactionCreate", async (interaction) => {
    if (!interaction.isRepliable()) return;
    if (isShuttingDown()) {
      // Assume another instance has already been spun up to handle traffic, and don't handle it
      console.log(
        "Interaction received but bot is shutting down. Not handling",
      );
      return;
    }
    await routeInteraction(interaction);
  });

  await client.login(TOKEN);
}

/**
 * Every worker receives every interaction. The worker holding a live session
 * answers its controls, an eligible worker answers everything else, and the
 * receipt claimed before the first response makes exactly one of them answer.
 */
async function routeInteraction(interaction: RepliableInteraction) {
  const handle = (signal: AbortSignal) =>
    handleInteractionCreate(interaction, signal);
  const scope = resolveInteractionScope(interaction);
  const guildId = scope === "general" ? undefined : interaction.guildId;
  if (guildId && getMeeting(guildId))
    return executeInteractionWork(interaction, handle);
  const startingMeetingId = guildId && getStartingMeetingId(guildId);
  if (guildId && startingMeetingId)
    return executeInteractionWork(interaction, (signal) =>
      scope === "owner"
        ? stopStartingSession(interaction, guildId, startingMeetingId)
        : handle(signal),
    );
  if (!isEligible()) return;
  if (!guildId) return executeInteractionWork(interaction, handle);
  const lease = await readLeaseForControl(interaction, guildId);
  if (lease === "unreadable") return;
  // This worker's own lease with no live meeting is one whose release failed at close.
  if (
    lease &&
    isLeaseActive(lease) &&
    lease.ownerInstanceId !== getRuntimeInstanceId()
  )
    return;
  if (scope === "session") return executeInteractionWork(interaction, handle);
  await executeInteractionWork(interaction, () =>
    replyRecordingEnded(interaction),
  );
}

/** Bounded, so a slow read cannot spend the three seconds the holder, if any, needs. */
async function readLeaseForControl(
  interaction: RepliableInteraction,
  guildId: string,
) {
  try {
    return await getActiveMeetingLease(
      guildId,
      AbortSignal.timeout(LIFECYCLE.interactionLeaseReadMs),
    );
  } catch (error) {
    console.warn("Lease read for a meeting control failed", {
      interactionId: interaction.id,
      error,
    });
    return "unreadable" as const;
  }
}

// Control IDs can contain meeting and user identifiers. Only registered
// slash commands have a finer timing label than the interaction category.
function interactionOperation(interaction: RepliableInteraction) {
  if (interaction.isChatInputCommand()) {
    const name = interaction.commandName;
    return Object.hasOwn(commandHandlers, name) ||
      ["leave", "startmeeting", "onboard"].includes(name)
      ? `command.${name}`
      : "command.other";
  }
  if (interaction.isButton()) return "interaction.button";
  if (interaction.isModalSubmit()) return "interaction.modal";
  if (interaction.isUserContextMenuCommand()) return "interaction.userMenu";
  if (interaction.isChannelSelectMenu()) return "interaction.channelMenu";
  return "interaction.other";
}

async function executeInteractionWork(
  interaction: RepliableInteraction,
  handle: (signal: AbortSignal) => Promise<void>,
) {
  const finish = startResponseTimer(
    {
      layer: "server",
      operation: interactionOperation(interaction),
      view: "bot",
    },
    (properties) =>
      captureEvent(RESPONSE_TIME_EVENT, {
        userId: interaction.user.id,
        guildId: interaction.guildId ?? undefined,
        properties: { ...properties, surface: "discord" },
      }),
  );
  const claim = await tryClaimInteraction(interaction);
  if (claim === "duplicate")
    console.log("Skipping duplicate interaction", {
      interactionId: interaction.id,
      interactionKind: resolveInteractionKind(interaction),
    });
  if (claim !== "claimed") return;
  const signal = operationSignal();
  let unregister = () => {};
  try {
    unregister = registerNotionMutationTracker(signal, (run) => run());
    await handle(signal);
    finish(signal.aborted ? "cancelled" : "success");
  } catch (e) {
    finish(signal.aborted ? "cancelled" : "error");
    console.error("Unknown error processing command: ", e);
    if (signal.aborted) {
      await sendInteractionNotice(interaction, {
        content: "That request did not complete. Please try again.",
        ephemeral: true,
      });
      return;
    }
    await sendInteractionNotice(interaction, "Unknown Error handling request.");
  } finally {
    unregister();
  }
}

export const isBotGatewayReady = () => client.isReady();

/** Runs once, when this worker first becomes eligible: queued controls, commands and occupied channels. */
export function startEligibleBotWork(): void {
  startMeetingControlCommandWorker(client);
  startChronoteAboutRefresh(client);
  void (async () => {
    await setupApplicationCommands(client, CLIENT_ID);
    await reevaluateOccupiedVoiceChannels(client);
  })().catch((error: unknown) =>
    console.error("Eligible bot initialization failed", error),
  );
}

export async function destroyBot(): Promise<void> {
  await client.destroy();
}
