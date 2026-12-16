import { escapeMarkdown } from "@discordjs/formatters";
import { ButtonStyle, ComponentType } from "discord-api-types/v10";
import type { BaseMessageOptions } from "discord.js";

export function buildFirstMeetingInstallerMessage(options: {
  guildId: string;
  serverName: string;
  siteUrl: string;
}): BaseMessageOptions {
  const { guildId, serverName, siteUrl } = options;
  const base = siteUrl.replace(/\/$/, "");
  const serverId = encodeURIComponent(guildId);
  return {
    content: `Thanks for adding Chronote to **${escapeMarkdown(serverName)}**.`,
    allowedMentions: { parse: [] },
    embeds: [
      {
        color: 0x00ae86,
        description: [
          "**Here's how to get your first notes:**",
          "",
          "1. Join a voice channel.",
          "2. Run `/startmeeting` in a text channel.",
          "3. When you're done, click **End Meeting** on the **Meeting Started** message.",
          "",
          "Chronote will post your notes in the same channel as that message.",
          "",
          "If you see **Open meeting**, you can follow the live transcript on the web.",
        ].join("\n"),
      },
    ],
    components: [
      {
        type: ComponentType.ActionRow,
        components: [
          {
            type: ComponentType.Button,
            label: "Open in Discord",
            style: ButtonStyle.Link,
            url: `https://discord.com/channels/${serverId}`,
          },
          {
            type: ComponentType.Button,
            label: "Open in Chronote",
            style: ButtonStyle.Link,
            url: `${base}/portal/meetings?scope=guild&serverId=${serverId}&via=welcome`,
          },
        ],
      },
    ],
  };
}
