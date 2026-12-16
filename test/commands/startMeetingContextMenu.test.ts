import { captureEvent } from "../../src/services/analyticsService";
import type { Client, UserContextMenuCommandInteraction } from "discord.js";
import { ApplicationCommandType } from "discord.js";
import { handleRequestStartMeeting } from "../../src/commands/startMeeting";
import {
  START_MEETING_CONTEXT_COMMAND_NAME,
  handleStartMeetingContextCommand,
  startMeetingContextCommand,
} from "../../src/commands/startMeetingContextMenu";

jest.mock("../../src/services/analyticsService", () => ({
  captureEvent: jest.fn(),
}));
jest.mock("../../src/commands/startMeeting", () => ({
  handleRequestStartMeeting: jest.fn(),
}));

const mockedHandleRequestStartMeeting =
  handleRequestStartMeeting as jest.MockedFunction<
    typeof handleRequestStartMeeting
  >;

type MockGuildMember = {
  voice: { channelId: string | null };
};

type MockInteraction = UserContextMenuCommandInteraction & {
  deferReply: jest.Mock;
  editReply: jest.Mock;
  reply: jest.Mock;
  user: { id: string; send: jest.Mock };
};

const makeClient = (botId: string | null = "bot-1"): Client =>
  ({ user: botId ? { id: botId } : null }) as Client;

const makeMember = (voiceChannelId: string | null): MockGuildMember => ({
  voice: { channelId: voiceChannelId },
});

const makeGuild = (members: Record<string, MockGuildMember>) => {
  const cache = new Map(Object.entries(members));
  return {
    id: "guild-1",
    members: {
      cache,
      fetch: jest.fn(async (userId: string) => {
        const member = cache.get(userId);
        if (!member) throw new Error("Member not found");
        return member;
      }),
    },
  };
};

const makeInteraction = (
  targetUserId = "bot-1",
  userId = "user-1",
  members: Record<string, MockGuildMember> = {
    "user-1": makeMember("voice-1"),
    "bot-1": makeMember(null),
  },
) =>
  ({
    guildId: "guild-1",
    guild: makeGuild(members),
    user: { id: userId, send: jest.fn().mockResolvedValue(undefined) },
    targetUser: { id: targetUserId },
    deferReply: jest.fn().mockResolvedValue(undefined),
    editReply: jest.fn().mockResolvedValue(undefined),
    reply: jest.fn().mockResolvedValue(undefined),
  }) as unknown as MockInteraction;

const expectedStartOptions = {
  deferredEphemeralReply: true,
  ephemeralErrors: true,
};

describe("start meeting context menu", () => {
  let consoleLogSpy: jest.SpiedFunction<typeof console.log>;
  let consoleWarnSpy: jest.SpiedFunction<typeof console.warn>;

  beforeEach(() => {
    jest.clearAllMocks();
    consoleLogSpy = jest
      .spyOn(console, "log")
      .mockImplementation(() => undefined);
    consoleWarnSpy = jest
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    mockedHandleRequestStartMeeting.mockResolvedValue(undefined);
  });

  afterEach(() => {
    consoleLogSpy.mockRestore();
    consoleWarnSpy.mockRestore();
  });

  it("registers a guild-only user context menu command", () => {
    expect(startMeetingContextCommand.toJSON()).toEqual(
      expect.objectContaining({
        name: START_MEETING_CONTEXT_COMMAND_NAME,
        type: ApplicationCommandType.User,
        dm_permission: false,
      }),
    );
  });

  it("starts a meeting when invoked on Chronote", async () => {
    const interaction = makeInteraction("bot-1");

    await handleStartMeetingContextCommand(makeClient("bot-1"), interaction);

    expect(interaction.deferReply).toHaveBeenCalledWith({ ephemeral: true });
    expect(mockedHandleRequestStartMeeting).toHaveBeenCalledWith(
      interaction,
      expectedStartOptions,
    );
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(captureEvent).not.toHaveBeenCalled();
  });

  it("starts a meeting when invoked on yourself", async () => {
    const interaction = makeInteraction("user-1", "user-1");

    await handleStartMeetingContextCommand(makeClient("bot-1"), interaction);

    expect(interaction.deferReply).toHaveBeenCalledWith({ ephemeral: true });
    expect(mockedHandleRequestStartMeeting).toHaveBeenCalledWith(
      interaction,
      expectedStartOptions,
    );
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it("waits for shared admission and propagates its failure without a second start", async () => {
    let deny: (error: Error) => void = () => {};
    mockedHandleRequestStartMeeting.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          deny = reject;
        }),
    );
    const interaction = makeInteraction("bot-1");
    let completed = false;
    const start = handleStartMeetingContextCommand(makeClient(), interaction);
    const outcome = start.then(
      () => {
        completed = true;
      },
      (error: Error) => error,
    );
    for (let index = 0; index < 8; index++) await Promise.resolve();
    expect(completed).toBe(false);
    expect(mockedHandleRequestStartMeeting).toHaveBeenCalledTimes(1);
    const blocked = new Error("Session admission closed during promotion");
    deny(blocked);
    expect(await outcome).toBe(blocked);
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it("starts a meeting when invoked on someone in the same voice channel", async () => {
    const interaction = makeInteraction("user-2", "user-1", {
      "user-1": makeMember("voice-1"),
      "user-2": makeMember("voice-1"),
      "bot-1": makeMember(null),
    });

    await handleStartMeetingContextCommand(makeClient("bot-1"), interaction);

    expect(interaction.deferReply).toHaveBeenCalledWith({ ephemeral: true });
    expect(mockedHandleRequestStartMeeting).toHaveBeenCalledWith(
      interaction,
      expectedStartOptions,
    );
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it("DMs when invoked on someone in a different voice channel", async () => {
    const interaction = makeInteraction("user-2", "user-1", {
      "user-1": makeMember("voice-1"),
      "user-2": makeMember("voice-2"),
      "bot-1": makeMember(null),
    });

    await handleStartMeetingContextCommand(makeClient("bot-1"), interaction);

    expect(mockedHandleRequestStartMeeting).not.toHaveBeenCalled();
    expect(interaction.user.send).toHaveBeenCalledWith(
      "I did not start a meeting because the selected user is in a different voice channel. Use Start meeting on yourself, Chronote, or someone in your current voice channel.",
    );
    expect(interaction.deferReply).toHaveBeenCalledWith({ ephemeral: true });
    expect(interaction.editReply).toHaveBeenCalledWith({
      content: "I sent you a DM with why Start meeting did not run.",
    });
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it("DMs when invoked on someone outside voice", async () => {
    const interaction = makeInteraction("user-2", "user-1", {
      "user-1": makeMember("voice-1"),
      "user-2": makeMember(null),
      "bot-1": makeMember(null),
    });

    await handleStartMeetingContextCommand(makeClient("bot-1"), interaction);

    expect(mockedHandleRequestStartMeeting).not.toHaveBeenCalled();
    expect(interaction.user.send).toHaveBeenCalledWith(
      "I did not start a meeting because the selected user is not in a voice channel. Use Start meeting on yourself, Chronote, or someone in your current voice channel.",
    );
    expect(interaction.deferReply).toHaveBeenCalledWith({ ephemeral: true });
    expect(interaction.editReply).toHaveBeenCalledWith({
      content: "I sent you a DM with why Start meeting did not run.",
    });
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it("falls back to an ephemeral reply when the DM fails", async () => {
    const interaction = makeInteraction("user-2", "user-1", {
      "user-1": makeMember("voice-1"),
      "user-2": makeMember("voice-2"),
      "bot-1": makeMember(null),
    });
    interaction.user.send.mockRejectedValue(new Error("DM disabled"));

    await handleStartMeetingContextCommand(makeClient("bot-1"), interaction);

    expect(mockedHandleRequestStartMeeting).not.toHaveBeenCalled();
    expect(interaction.deferReply).toHaveBeenCalledWith({ ephemeral: true });
    expect(interaction.editReply).toHaveBeenCalledWith({
      content:
        "I did not start a meeting because the selected user is in a different voice channel. Use Start meeting on yourself, Chronote, or someone in your current voice channel.",
    });
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it("excludes the target and all channel identifiers when reporting an invalid selection", async () => {
    const interaction = makeInteraction("private-target", "user-1", {
      "user-1": makeMember("private-origin"),
      "private-target": makeMember("private-destination"),
    });
    await handleStartMeetingContextCommand(makeClient(), interaction);
    expect(jest.mocked(captureEvent).mock.calls).toEqual([
      [
        "meeting_start_result",
        {
          guildId: "guild-1",
          userId: "user-1",
          properties: {
            surface: "discord",
            entry: "context_menu",
            outcome: "blocked",
            reason: "different_voice_channel",
          },
        },
      ],
    ]);
    expect(mockedHandleRequestStartMeeting).not.toHaveBeenCalled();
  });

  it("DMs when the invoker is not in a voice channel", async () => {
    const interaction = makeInteraction("bot-1", "user-1", {
      "user-1": makeMember(null),
      "bot-1": makeMember(null),
    });

    await handleStartMeetingContextCommand(makeClient("bot-1"), interaction);

    expect(mockedHandleRequestStartMeeting).not.toHaveBeenCalled();
    expect(interaction.user.send).toHaveBeenCalledWith(
      "Join a voice channel, then use Start meeting on yourself, Chronote, or someone in that voice channel.",
    );
    expect(interaction.deferReply).toHaveBeenCalledWith({ ephemeral: true });
    expect(interaction.editReply).toHaveBeenCalledWith({
      content: "I sent you a DM with why Start meeting did not run.",
    });
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it("blocks while the bot user is unavailable", async () => {
    const interaction = makeInteraction("bot-1");

    await handleStartMeetingContextCommand(makeClient(null), interaction);

    expect(mockedHandleRequestStartMeeting).not.toHaveBeenCalled();
    expect(interaction.deferReply).not.toHaveBeenCalled();
    expect(interaction.reply).toHaveBeenCalledWith({
      content: "The bot is still starting up. Try again in a moment.",
      ephemeral: true,
    });
  });
});
