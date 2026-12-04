/** @jest-environment node */
import {
  ChannelType,
  MessageFlags,
  PermissionsBitField,
  type ButtonInteraction,
} from "discord.js";
import { handleAutoRecordSetupButton } from "../../src/commands/autoRecordSetup";
import { getMeetingHistoryService } from "../../src/services/meetingHistoryService";
import { getChronoteDemo } from "../../src/services/chronoteDemo";
import {
  createChannelAutoRecord,
  getAutoRecordSetupAvailability,
} from "../../src/services/autorecordService";
import {
  autoRecordSetupId,
  type AutoRecordSetupAction,
} from "../../src/utils/autoRecordSetup";
import { history } from "../services/meetingDelivery.fixture";

jest.mock("../../src/services/meetingHistoryService", () => ({
  getMeetingHistoryService: jest.fn(),
}));
jest.mock("../../src/services/chronoteDemo", () => ({
  ...jest.requireActual("../../src/services/chronoteDemo"),
  getChronoteDemo: jest.fn(),
}));
jest.mock("../../src/services/autorecordService", () => ({
  createChannelAutoRecord: jest.fn(),
  getAutoRecordSetupAvailability: jest.fn(),
}));
jest.mock("../../src/services/configService", () => ({
  config: { frontend: { siteUrl: "https://chronote.test" } },
}));

const guildId = "1249723747896918109";
const voiceId = "1249723747896918110";
const notesId = "1249723747896918111";
const userId = "1249723747896918112";
const botId = "1249723747896918113";
const messageId = "1249723747896918114";
const key = `${voiceId}#2026-01-01T00:00:00.000Z`;

function button(action: AutoRecordSetupAction, manage = true) {
  const channelPermissions = new PermissionsBitField(
    PermissionsBitField.Flags.Administrator,
  );
  const member = {
    id: userId,
    permissions: new PermissionsBitField(
      manage
        ? PermissionsBitField.Flags.ManageChannels |
            PermissionsBitField.Flags.ManageGuild
        : 0n,
    ),
  };
  const interaction = {
    customId: autoRecordSetupId(action, key, notesId),
    channelId: notesId,
    message: {
      id: messageId,
      author: { id: botId },
      flags: { has: () => action !== "open" },
    },
    client: { user: { id: botId } },
    user: { id: userId },
    guild: {
      id: guildId,
      members: {
        fetch: jest.fn(async () => member),
        fetchMe: jest.fn(async () => ({ id: botId })),
      },
      channels: {
        fetch: jest.fn(async (id: string) => ({
          id,
          name: id,
          type: id === voiceId ? ChannelType.GuildVoice : ChannelType.GuildText,
          permissionsFor: () => channelPermissions,
        })),
      },
    },
    deferred: true,
    deferReply: jest.fn(),
    deferUpdate: jest.fn(),
    editReply: jest.fn(),
  };
  return {
    interaction,
    run: (signal?: AbortSignal) =>
      handleAutoRecordSetupButton(
        interaction as unknown as ButtonInteraction,
        signal,
      ),
  };
}

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(getAutoRecordSetupAvailability).mockResolvedValue("available");
  jest.mocked(createChannelAutoRecord).mockResolvedValue(true);
  jest.mocked(getChronoteDemo).mockResolvedValue(undefined);
  jest.mocked(getMeetingHistoryService).mockResolvedValue(
    history({
      guildId,
      channelId: voiceId,
      textChannelId: notesId,
      channelId_timestamp: key,
      notesChannelId: notesId,
      notesMessageIds: [messageId, "1249723747896918115"],
      startReason: "manual_command",
    }),
  );
});

test("opening from an earlier notes chunk previews the delivered pair privately and cancelling writes nothing", async () => {
  const { interaction, run } = button("open");
  await run();
  expect(interaction.deferReply).toHaveBeenCalledWith({
    flags: MessageFlags.Ephemeral,
  });
  const preview = interaction.editReply.mock.calls[0]?.[0];
  expect(preview.content).toContain(`<#${voiceId}>`);
  expect(preview.content).toContain(`<#${notesId}>`);
  expect(
    preview.components[0]
      .toJSON()
      .components.map(({ label }: { label: string }) => label),
  ).toEqual(["Enable auto-recording", "Cancel"]);
  await button("cancel").run();
  expect(createChannelAutoRecord).not.toHaveBeenCalled();
});

test("confirmation checks authorization again and links to the created rule", async () => {
  await button("enable", false).run();
  expect(createChannelAutoRecord).not.toHaveBeenCalled();
  const { interaction, run } = button("enable");
  await run();
  expect(interaction.deferUpdate).toHaveBeenCalled();
  expect(createChannelAutoRecord).toHaveBeenCalledWith(
    {
      guildId,
      channelId: voiceId,
      textChannelId: notesId,
      userId,
    },
    expect.any(AbortSignal),
  );
  expect(
    interaction.editReply.mock.calls[0]?.[0].components[0].toJSON()
      .components[0],
  ).toMatchObject({
    label: "Manage this rule",
    url: `https://chronote.test/portal/server/${guildId}/settings?channelId=${voiceId}`,
  });
});

test("shutdown releases a setup interaction waiting for a Discord member", async () => {
  const shutdown = new AbortController();
  const requested = Promise.withResolvers<void>();
  const { interaction, run } = button("enable");
  interaction.guild.members.fetch.mockImplementationOnce(() => {
    requested.resolve();
    return new Promise(() => {});
  });
  const pending = run(shutdown.signal);
  await requested.promise;
  shutdown.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(createChannelAutoRecord).not.toHaveBeenCalled();
});

test("a setup timeout replaces the private thinking reply with retry advice", async () => {
  const timeout = new AbortController();
  const timeoutSignal = jest
    .spyOn(AbortSignal, "timeout")
    .mockReturnValueOnce(timeout.signal);
  const requested = Promise.withResolvers<void>();
  const { interaction, run } = button("open");
  interaction.guild.members.fetch.mockImplementationOnce(() => {
    requested.resolve();
    return new Promise(() => {});
  });

  try {
    const pending = run();
    await requested.promise;
    timeout.abort();
    await pending;
    expect(interaction.editReply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining("Try again from the meeting notes."),
      }),
    );
  } finally {
    timeoutSignal.mockRestore();
  }
});
