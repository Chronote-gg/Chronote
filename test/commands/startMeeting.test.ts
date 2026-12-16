/** @jest-environment node */
import { captureEvent } from "../../src/services/analyticsService";
import {
  RecordingVoiceNotReadyError,
  RecordingStartStoppedError,
} from "../../src/services/voiceSession";
import { createMeetingStartDiscordFixture } from "../fixtures/meetingStart";
import { createUpgradeRecordingLimitNotice } from "../fixtures/recordingLimitNotice";
import {
  ChannelType,
  ChatInputCommandInteraction,
  UserContextMenuCommandInteraction,
  InteractionResponse,
  ActionRowBuilder,
  Message,
  PermissionFlagsBits,
  PermissionsBitField,
  TextChannel,
} from "discord.js";
import * as chronoteDemo from "../../src/services/chronoteDemo";
import { updateMeetingProcessingMessage } from "../../src/embed";
import { getRollingUsageForGuild } from "../../src/services/meetingUsageService";
import {
  encounterRecordingLimit,
  deliverRecordingLimitNotice,
} from "../../src/services/recordingLimitService";
import { deleteMeeting, initializeMeeting } from "../../src/meetings";
import { listConfigOverridesForScope } from "../../src/services/configOverridesService";
import { handleRequestStartMeeting } from "../../src/commands/startMeeting";
import { closeMeeting } from "../../src/services/meetingClose";
import { resolveMeetingVoiceSettings } from "../../src/services/meetingVoiceSettingsService";
import { resolveServerMeetingArtifactAccess } from "../../src/services/meetingArtifactAccessService";
import { getActiveMeetingLeaseForGuild } from "../../src/services/meetingLease";
import { getGuildLimits } from "../../src/services/subscriptionService";
import { checkBotPermissions } from "../../src/utils/permissions";
import type { MeetingData } from "../../src/types/meeting-data";
import { getMeetingHistoryTransitionRepository } from "../../src/repositories/meetingHistoryTransitions";

jest.mock("../../src/services/analyticsService", () => ({
  captureEvent: jest.fn(),
}));

function expectStartResult(
  outcome: string,
  reason: string,
  entry = "slash_command",
) {
  expect(
    jest
      .mocked(captureEvent)
      .mock.calls.filter(([name]) => name === "meeting_start_result"),
  ).toEqual([
    [
      "meeting_start_result",
      {
        guildId: guild.id,
        userId: creator.id,
        properties: { surface: "discord", entry, outcome, reason },
      },
    ],
  ]);
}

const { client, guild, creator, bot, botMember, voice, notes, resetStart } =
  createMeetingStartDiscordFixture();
let serverDestination: string | undefined;
let voiceDestination: string | undefined;
let fetchChannel: jest.SpyInstance;
let send: jest.SpyInstance;
jest.mock("../../src/services/meetingUsageService", () => ({
  getRollingUsageForGuild: jest.fn(),
  getRollingWindowMs: jest.fn(() => 7 * 86400000),
  getNextAvailableAt: jest.fn(() => "2026-10-20T00:00:00Z"),
}));
jest.mock("../../src/services/summaryUpgradeService", () => ({
  claimSummaryUpgrade: jest.fn(async () => undefined),
}));
jest.mock("../../src/services/recordingLimitService", () => ({
  encounterRecordingLimit: jest.fn(),
  deliverRecordingLimitNotice: jest.fn(async (notice, deliver) => deliver()),
}));
const invocation: TextChannel = Reflect.construct(TextChannel, [
  guild,
  { id: "invocation", type: ChannelType.GuildText, name: "general" },
  client,
]);
const published: Message<true> = Reflect.construct(Message, [
  client,
  {
    id: "published",
    channel_id: notes.id,
    guild_id: guild.id,
    author: { id: bot.id, username: bot.username },
    timestamp: "2026-10-16T00:00:00Z",
  },
]);
let warning: jest.SpyInstance;
function interaction(
  contextMenu = false,
  explicitChannelId?: string,
  channelId = invocation.id,
) {
  const data = {
    id: "interaction",
    application_id: bot.id,
    token: "fake",
    type: 2,
    entitlements: [],
    authorizing_integration_owners: {},
    guild_id: guild.id,
    channel: { id: channelId },
    user: { id: creator.id, username: creator.username },
    data: {
      id: "command",
      name: contextMenu ? "Start meeting" : "startmeeting",
      type: contextMenu ? 2 : 1,
      target_id: creator.id,
      resolved: {
        channels: { [notes.id]: { id: notes.id, type: 0, name: notes.name } },
        users: { [creator.id]: { id: creator.id, username: creator.username } },
      },
      options: explicitChannelId
        ? [{ name: "notes-channel", type: 7, value: explicitChannelId }]
        : [],
    },
  };
  const request:
    ChatInputCommandInteraction | UserContextMenuCommandInteraction =
    Reflect.construct(
      contextMenu
        ? UserContextMenuCommandInteraction
        : ChatInputCommandInteraction,
      [client, data],
    );
  jest.spyOn(request, "deferReply").mockImplementation(async () => {
    request.deferred = true;
    return Reflect.construct(InteractionResponse, [request]);
  });
  jest
    .spyOn(request, "reply")
    .mockResolvedValue(Reflect.construct(InteractionResponse, [request]));
  jest.spyOn(request, "editReply").mockResolvedValue(published);
  return request;
}
async function currentMeeting(): Promise<MeetingData> {
  return jest.mocked(initializeMeeting).mock.results[0].value;
}

beforeEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  warning = jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.mocked(getActiveMeetingLeaseForGuild).mockResolvedValue(undefined);
  serverDestination = "server-notes";
  voiceDestination = "voice-notes";
  ({ fetchChannel, send } = resetStart({
    published,
    notesPermissions: [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.ReadMessageHistory,
    ],
    selectDestination: (scope) =>
      scope === "channel" ? voiceDestination : serverDestination,
  }));
  for (const channel of [voice, notes, invocation]) {
    client.channels.cache.set(channel.id, channel);
    guild.channels.cache.set(channel.id, channel);
  }
  jest.spyOn(invocation, "send").mockResolvedValue(published);
  jest
    .spyOn(invocation, "permissionsFor")
    .mockReturnValue(
      new PermissionsBitField([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
      ]),
    );
});

afterEach(() => warning.mockRestore());

test.each([false, true])(
  "private_reply_in_same_and_different_channels (same=%s)",
  async (same) => {
    const request = interaction(
      false,
      undefined,
      same ? notes.id : invocation.id,
    );
    await handleRequestStartMeeting(request);
    expect(request.deferReply).toHaveBeenCalledWith({ ephemeral: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(invocation.send).not.toHaveBeenCalled();
    expect(request.reply).not.toHaveBeenCalled();
    expect((await currentMeeting()).startMessageId).toBe(published.id);
  },
);

test.each([false, true])(
  "slash_and_context_menu_share_defaults (context=%s)",
  async (context) => {
    const request = interaction(context);
    if (context) request.deferred = true;
    await handleRequestStartMeeting(
      request,
      context ? { deferredEphemeralReply: true } : undefined,
    );
    expect(fetchChannel).toHaveBeenCalledWith("voice-notes");
    expect(initializeMeeting).toHaveBeenCalledWith(
      expect.objectContaining({ textChannel: notes }),
    );
    expectStartResult(
      "started",
      "initialized",
      context ? "context_menu" : "slash_command",
    );
    expect(request.deferReply).toHaveBeenCalledTimes(context ? 0 : 1);
  },
);

test.each([
  [new RecordingVoiceNotReadyError(), "failed", "voice_not_ready"],
  [new RecordingStartStoppedError(), "cancelled", "stopped"],
  [new RecordingStartStoppedError(true), "cancelled", "empty_channel"],
] as const)(
  "classifies pre-capture outcomes without exporting error content: %s",
  async (error, outcome, reason) => {
    jest.mocked(initializeMeeting).mockRejectedValueOnce(error);
    await handleRequestStartMeeting(interaction());
    expectStartResult(outcome, reason);
  },
);

test("a failed Discord deferral reports one failure without starting", async () => {
  const request = interaction();
  const error = new Error("synthetic private response");
  jest.mocked(request.deferReply).mockRejectedValueOnce(error);
  await expect(handleRequestStartMeeting(request)).rejects.toBe(error);
  expect(initializeMeeting).not.toHaveBeenCalled();
  expectStartResult("failed", "interaction_failed");
});

test("a missing voice channel remains a single blocked attempt if replying fails", async () => {
  guild.voiceStates.cache.delete(creator.id);
  const request = interaction();
  jest
    .mocked(request.editReply)
    .mockRejectedValueOnce(new Error("synthetic failed edit"));
  await expect(handleRequestStartMeeting(request)).rejects.toThrow(
    "synthetic failed edit",
  );
  expectStartResult("blocked", "not_in_voice");
  expect(initializeMeeting).not.toHaveBeenCalled();
});

test("acknowledgment_links_to_published_message", async () => {
  const request = interaction();
  await handleRequestStartMeeting(request);
  const acknowledgment = jest.mocked(request.editReply).mock.calls[0][0];
  expect(acknowledgment).toEqual(
    expect.objectContaining({
      content: expect.stringContaining("Voice"),
      allowedMentions: { parse: [] },
    }),
  );
  if (typeof acknowledgment === "string" || !acknowledgment.components)
    throw new Error("Missing acknowledgment components");
  expect(acknowledgment.content).toContain(`<#${notes.id}>`);
  const row = acknowledgment.components[0];
  expect(row).toBeInstanceOf(ActionRowBuilder);
  if (!(row instanceof ActionRowBuilder))
    throw new Error("Expected action row");
  expect(row.toJSON().components[0]).toEqual(
    expect.objectContaining({ label: "View recording", url: published.url }),
  );
});

test("an explicit destination skips configured defaults", async () => {
  await handleRequestStartMeeting(interaction(false, notes.id));
  expect(fetchChannel).toHaveBeenCalledWith(notes.id);
  expect(listConfigOverridesForScope).not.toHaveBeenCalled();
});

test("publication_failure_preserves_owned_capture", async () => {
  send.mockRejectedValueOnce(
    new Error("Discord accepted send but response timed out"),
  );
  const request = interaction();
  await handleRequestStartMeeting(request);
  const meeting = await currentMeeting();
  expect(closeMeeting).toHaveBeenCalledWith(meeting, {
    endReason: "unknown",
    abnormal: true,
  });
  expect(meeting.startMessageId).toBeUndefined();
  expect(deleteMeeting).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
  expect(request.editReply).toHaveBeenCalledWith(
    expect.stringContaining("could not be confirmed"),
  );
  expect(request.editReply).not.toHaveBeenCalledWith(
    expect.objectContaining({ components: expect.anything() }),
  );
  expectStartResult("started", "initialized");
});

test("ack_failure_keeps_published_recording", async () => {
  const request = interaction();
  jest
    .mocked(request.editReply)
    .mockRejectedValueOnce(new Error("expired interaction"));
  await handleRequestStartMeeting(request);
  expect(closeMeeting).not.toHaveBeenCalled();
  expect((await currentMeeting()).startMessageId).toBe(published.id);
  expect(send).toHaveBeenCalledTimes(1);
  expect(request.editReply).toHaveBeenCalledTimes(1);
  expect(warning).toHaveBeenCalledWith(
    "Failed to acknowledge meeting start",
    expect.objectContaining({ meetingId: "meeting-1" }),
  );
  expectStartResult("started", "initialized");
});

test("running_destination_is_frozen", async () => {
  await handleRequestStartMeeting(interaction());
  voiceDestination = "different-notes";
  serverDestination = "other-default";
  const meeting = await currentMeeting();
  expect(meeting.textChannel).toBe(notes);
  expect(meeting.startMessageId).toBe(published.id);
  expect(fetchChannel).toHaveBeenCalledTimes(1);
  expect(initializeMeeting).toHaveBeenCalledTimes(1);
  meeting.attendance = new Set();
  const fetchPublished = jest
    .spyOn(notes.messages, "fetch")
    .mockResolvedValue(published);
  const editPublished = jest
    .spyOn(published, "edit")
    .mockResolvedValue(published);
  await updateMeetingProcessingMessage(meeting);
  expect(fetchPublished).toHaveBeenCalledWith(published.id);
  expect(editPublished).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
  expect(invocation.send).not.toHaveBeenCalled();
});

test("starter access is checked before named bot permission errors", async () => {
  jest
    .spyOn(notes, "permissionsFor")
    .mockReturnValue(new PermissionsBitField());
  jest.mocked(checkBotPermissions).mockReturnValue({
    success: false,
    errorMessage: "private-notes is missing bot permissions",
  });
  const request = interaction();
  await handleRequestStartMeeting(request);
  expect(initializeMeeting).not.toHaveBeenCalled();
  expect(checkBotPermissions).not.toHaveBeenCalled();
  expect(request.editReply).toHaveBeenCalledWith(
    expect.not.stringContaining("private-notes"),
  );
});

test.each([
  ["early lease lookup", getActiveMeetingLeaseForGuild],
  ["artifact access lookup", resolveServerMeetingArtifactAccess],
  ["voice settings lookup", resolveMeetingVoiceSettings],
  ["subscription lookup", getGuildLimits],
])(
  "%s rejection completes the deferred reply before initialization",
  async (_, lookup) => {
    const failure = new Error("private-notes voice-notes lookup unavailable");
    jest.mocked(lookup).mockRejectedValueOnce(failure);
    const request = interaction();
    await expect(handleRequestStartMeeting(request)).resolves.toBeUndefined();
    expect(request.deferReply).toHaveBeenCalledWith({ ephemeral: true });
    expect(request.editReply).toHaveBeenCalledTimes(1);
    expect(request.editReply).toHaveBeenCalledWith(
      "Recording could not be started. Please try again.",
    );
    expect(warning).toHaveBeenCalledWith(
      "Failed to prepare or start meeting",
      expect.objectContaining({ guildId: guild.id, error: failure }),
    );
    expect(initializeMeeting).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(invocation.send).not.toHaveBeenCalled();
    expect(closeMeeting).not.toHaveBeenCalled();
  },
);

test("a live lease rejects admission before publication", async () => {
  jest.mocked(getActiveMeetingLeaseForGuild).mockResolvedValueOnce({
    leaseExpiresAt: Math.floor(Date.now() / 1000) + 60,
  } as never);
  const request = interaction();
  await handleRequestStartMeeting(request);
  expect(initializeMeeting).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(request.editReply).toHaveBeenCalledWith(
    expect.stringContaining("already active"),
  );
  expectStartResult("blocked", "already_active");
});

test.each([false, true])(
  "initial recovery history preserves the notes route and demo marker (guided: %s)",
  async (guidedDemo) => {
    const demo = jest.spyOn(chronoteDemo, "getChronoteDemo").mockResolvedValue(
      guidedDemo
        ? {
            guildId: guild.id,
            voiceChannelId: voice.id,
            outputChannelId: notes.id,
          }
        : undefined,
    );
    try {
      await handleRequestStartMeeting(interaction());
      const { sessionLeaseInput } =
        jest.requireActual<typeof import("../../src/meetings")>(
          "../../src/meetings",
        );
      const input = sessionLeaseInput({
        ...jest.mocked(initializeMeeting).mock.calls[0][0],
        meetingId: "meeting-1",
      });
      expect(input).toMatchObject({
        textChannelId: notes.id,
        history: {
          textChannelId: notes.id,
          guidedDemo: guidedDemo || undefined,
        },
      });
    } finally {
      demo.mockRestore();
    }
  },
);

test("rolling limits use the deferred delivery policy before publication", async () => {
  const resolved = await getGuildLimits(guild.id);
  jest.mocked(getGuildLimits).mockResolvedValueOnce({
    ...resolved,
    limits: { ...resolved.limits, maxMeetingMinutesRolling: 240 },
  });
  jest.mocked(getRollingUsageForGuild).mockResolvedValueOnce({
    usedSeconds: 240 * 60,
    meetings: [],
    windowStartIso: "2026-10-01T00:00:00Z",
    windowEndIso: "2026-10-08T00:00:00Z",
    nextAvailableAtIso: null,
  });
  jest
    .mocked(encounterRecordingLimit)
    .mockImplementationOnce(async (input) =>
      createUpgradeRecordingLimitNotice(input),
    );
  const request = interaction();
  await handleRequestStartMeeting(request);
  expect(deliverRecordingLimitNotice).toHaveBeenCalledWith(
    expect.anything(),
    expect.any(Function),
    "edit",
  );
  expect(request.editReply).toHaveBeenCalledWith(
    expect.objectContaining({
      content: expect.stringContaining("limit reached"),
      allowedMentions: { parse: [] },
    }),
  );
  expect(initializeMeeting).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expectStartResult("blocked", "weekly_limit");
});

test("the invocation channel needs no public posting permission for a routed start", async () => {
  jest
    .spyOn(invocation, "permissionsFor")
    .mockReturnValue(new PermissionsBitField());
  await handleRequestStartMeeting(interaction());
  expect(send).toHaveBeenCalledTimes(1);
  expect(invocation.send).not.toHaveBeenCalled();
});

test("a missing configured destination blocks instead of falling back", async () => {
  fetchChannel.mockResolvedValueOnce(null);
  const request = interaction();
  await handleRequestStartMeeting(request);
  expect(request.editReply).toHaveBeenCalledWith(
    expect.stringContaining("notes channel is unavailable"),
  );
  expect(initializeMeeting).not.toHaveBeenCalled();
  expect(invocation.send).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expectStartResult("blocked", "notes_destination");
});

test("initialization rejection does not publish or invent a success link", async () => {
  jest
    .mocked(initializeMeeting)
    .mockRejectedValueOnce(new Error("recording admission rejected"));
  const request = interaction();
  await expect(handleRequestStartMeeting(request)).resolves.toBeUndefined();
  expect(send).not.toHaveBeenCalled();
  expect(invocation.send).not.toHaveBeenCalled();
  expect(initializeMeeting).toHaveBeenCalledTimes(1);
  expect(request.editReply).toHaveBeenCalledTimes(1);
  expect(request.editReply).toHaveBeenCalledWith(
    "Recording could not be started. Please try again.",
  );
  expect(warning).toHaveBeenCalledWith(
    "Failed to prepare or start meeting",
    expect.objectContaining({ error: expect.any(Error) }),
  );
  expect(closeMeeting).not.toHaveBeenCalled();
  expectStartResult("unconfirmed", "start_error");
});

test.each([
  [
    true,
    false,
    "Recording ended before Chronote could post the start message.",
  ],
  [true, true, "Recording ended before Chronote could post the start message."],
  [
    false,
    true,
    "Chronote lost control of the recording before it could post the start message.",
  ],
] as const)(
  "a skipped start notice replies without claiming recovery (finishing=%s, lease lost=%s)",
  async (finishing, leaseLost, reason) => {
    jest.mocked(initializeMeeting).mockResolvedValueOnce({
      guildId: guild.id,
      meetingId: "already-ended",
      voiceChannel: voice,
      textChannel: notes,
      finishing,
      ownershipSignal: leaseLost ? AbortSignal.abort() : undefined,
    } as MeetingData);
    const request = interaction();
    await handleRequestStartMeeting(request);
    expect(send).not.toHaveBeenCalled();
    expect(closeMeeting).not.toHaveBeenCalled();
    expect(request.editReply).toHaveBeenCalledWith(
      `${reason} Any notes will appear in <#${notes.id}>.`,
    );
  },
);

test("accessible destination bot permissions are checked at that destination", async () => {
  jest.mocked(checkBotPermissions).mockReturnValueOnce({
    success: false,
    errorMessage: "Missing bot permissions in private-notes.",
  });
  const request = interaction();
  await handleRequestStartMeeting(request);
  expect(checkBotPermissions).toHaveBeenCalledWith(voice, notes, botMember);
  expect(request.editReply).toHaveBeenCalledWith(
    "Missing bot permissions in private-notes.",
  );
  expect(initializeMeeting).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expectStartResult("blocked", "bot_permissions");
});

test("routed starts preserve context, tags, controls and open the unified details", async () => {
  jest.mocked(initializeMeeting).mockResolvedValueOnce({
    guildId: guild.id,
    meetingId: "meeting-1",
    voiceChannel: voice,
    textChannel: notes,
    startTime: new Date("2026-10-16T00:00:00Z"),
    reservation: {
      sessionMode: "meeting",
      historyKey: {
        guildId: guild.id,
        channelId_timestamp: "voice-1#synthetic",
      },
    },
  } as MeetingData);
  const request = interaction();
  if (!request.isChatInputCommand()) throw new Error("Expected slash command");
  jest
    .spyOn(request.options, "getString")
    .mockImplementation((name) =>
      name === "context" ? "Planning" : name === "tags" ? "roadmap,team" : null,
    );
  jest.mocked(resolveServerMeetingArtifactAccess).mockResolvedValueOnce({
    transcriptAccessEnabled: true,
    audioAccessEnabled: true,
  });
  await handleRequestStartMeeting(request);
  expect(initializeMeeting).toHaveBeenCalledWith(
    expect.objectContaining({
      meetingContext: "Planning",
      tags: ["roadmap", "team"],
      textChannel: notes,
    }),
  );
  const payload = send.mock.calls[0][0];
  expect(payload.components[0].toJSON().components).toEqual([
    expect.objectContaining({ custom_id: "end_meeting" }),
    expect.objectContaining({ custom_id: "edit_tags" }),
    expect.objectContaining({
      label: "Open meeting",
      url: expect.stringContaining(
        "/portal/meetings/guild-1/voice-1%23synthetic",
      ),
    }),
  ]);
});

test("startMessageId is saved after the start message is posted", async () => {
  const order: string[] = [];
  send.mockImplementation(async () => {
    order.push("posted");
    return published;
  });
  const transition = jest.mocked(
    getMeetingHistoryTransitionRepository().transitionMeetingHistory,
  );
  transition.mockImplementation(async () => {
    order.push("saved");
    return "applied";
  });
  const historyKey = {
    guildId: guild.id,
    channelId_timestamp: `${voice.id}#synthetic-start`,
  };
  jest.mocked(initializeMeeting).mockResolvedValueOnce({
    guildId: guild.id,
    meetingId: "meeting-1",
    voiceChannel: voice,
    textChannel: notes,
    startTime: new Date("2026-10-16T00:00:00Z"),
    reservation: {
      sessionMode: "meeting",
      guildId: guild.id,
      meetingId: "meeting-1",
      ownerInstanceId: "synthetic-owner",
      executionVersion: 1,
      voiceOperationAttemptId: "synthetic-attempt",
      reservedAt: Date.parse("2026-10-16T00:00:00Z"),
      historyKey,
    },
  } as MeetingData);

  await handleRequestStartMeeting(interaction());

  expect(order).toEqual(["posted", "saved"]);
  expect(transition).toHaveBeenCalledWith(
    expect.objectContaining({
      key: historyKey,
      expectedMeetingId: "meeting-1",
      expectedOwnerInstanceId: "synthetic-owner",
      expectedExecutionVersion: 1,
      expectedStatus: "in_progress",
      patch: expect.objectContaining({ startMessageId: published.id }),
    }),
  );
});
