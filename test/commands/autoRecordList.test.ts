/** @jest-environment node */
import {
  PermissionsBitField,
  type ChatInputCommandInteraction,
  type EmbedBuilder,
} from "discord.js";
import { handleAutoRecordCommand } from "../../src/commands/autorecord";
import { listAutoRecordSettings } from "../../src/services/autorecordService";
import { resolveConfigString } from "../../src/services/unifiedConfigService";

jest.mock("../../src/services/autorecordService", () => ({
  listAutoRecordSettings: jest.fn(),
}));
jest.mock("../../src/services/unifiedConfigService", () => ({
  resolveConfigString: jest.fn(),
}));

test("/autorecord list keeps server and channel rules in order with their destination and status", async () => {
  const member = {
    id: "operator",
    permissions: new PermissionsBitField(
      PermissionsBitField.Flags.ManageChannels,
    ),
  };
  const channels = new Map([
    ["voice", { name: "Standup" }],
    ["default", { name: "Server notes" }],
    ["override", { name: "Team notes" }],
  ]);
  const reply = jest.fn<Promise<void>, [{ embeds: EmbedBuilder[] }]>(
    async () => {},
  );
  const interaction = {
    options: { getSubcommand: () => "list" },
    user: { id: member.id },
    member,
    guild: {
      id: "guild",
      members: { cache: new Map([[member.id, member]]) },
      channels: { cache: channels },
    },
    reply,
  };

  const rule = {
    guildId: interaction.guild.id,
    createdBy: member.id,
    createdAt: "2026-01-01T00:00:00.000Z",
    enabled: true,
    recordAll: false,
  };
  jest.mocked(listAutoRecordSettings).mockResolvedValueOnce([
    { ...rule, channelId: "ALL", recordAll: true },
    { ...rule, channelId: "voice", textChannelId: "override", enabled: false },
    { ...rule, channelId: "deleted", textChannelId: "missing" },
  ]);
  jest.mocked(resolveConfigString).mockResolvedValueOnce("default");

  await handleAutoRecordCommand(
    interaction as unknown as ChatInputCommandInteraction,
  );

  expect(reply).toHaveBeenCalledTimes(1);
  const { embeds } = reply.mock.calls[0][0];
  expect(embeds).toHaveLength(1);
  expect(embeds[0].toJSON()).toMatchObject({
    title: "Auto-Record Settings",
    description: "Found 3 auto-record configuration(s) for this server",
    fields: [
      {
        name: "📹 All Voice Channels",
        value: "Text Channel: Server notes\nStatus: ✅ Enabled",
        inline: false,
      },
      {
        name: "🎤 Standup",
        value: "Text Channel: Team notes\nStatus: ❌ Disabled",
        inline: true,
      },
      {
        name: "🎤 Unknown Channel",
        value: "Text Channel: Default notes channel\nStatus: ✅ Enabled",
        inline: true,
      },
    ],
  });
});
