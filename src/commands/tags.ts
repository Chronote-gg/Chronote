import {
  ensureUserCanAccessMeeting,
  type MeetingAccessContext,
} from "../services/meetingAccessService";
import { isRestrictedGuildMeeting } from "../utils/meetingVisibility";
import { readSavedMeetingForInteraction } from "./savedMeetingInteraction";
import { waitForAbortable } from "../utils/waitForAbortable";
import {
  ActionRowBuilder,
  ButtonInteraction,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ModalSubmitInteraction,
} from "discord.js";
import { getMeeting } from "../meetings";
import { normalizeTags, parseTags, topTags } from "../utils/tags";
import {
  getMeetingHistoryService,
  listRecentMeetingsForGuildService,
  updateMeetingTagsService,
} from "../services/meetingHistoryService";

import {
  EDIT_TAGS_BUTTON_ID,
  EDIT_TAGS_MODAL_ID as TAG_MODAL_ID,
} from "../botInteractionScope";

const TAG_INPUT_ID = "tags_input";
const TAG_HISTORY_PREFIX = "edit_tags_history";

export function isEditTagsButton(customId: string) {
  return customId === EDIT_TAGS_BUTTON_ID;
}

export function isEditTagsModal(customId: string) {
  return customId === TAG_MODAL_ID;
}

export function isEditTagsHistoryButton(customId: string) {
  return customId.startsWith(`${TAG_HISTORY_PREFIX}:`);
}

export function isEditTagsHistoryModal(customId: string) {
  return customId.startsWith(`${TAG_HISTORY_PREFIX}_modal:`);
}

const inactiveTagsControl = {
  content: "This meeting control is no longer active.",
  ephemeral: true,
} as const;

function meetingForTagControl(guildId: string | null, messageId: string) {
  const meeting = guildId ? getMeeting(guildId) : null;
  return meeting?.startMessageId === messageId &&
    !meeting.finishing &&
    !meeting.finished
    ? meeting
    : null;
}

async function readTagSuggestions(
  guildId: string,
  userId: string,
  signal: AbortSignal,
) {
  const recent = await listRecentMeetingsForGuildService(guildId, 18, {
    signal,
  });
  const candidates = recent
    .filter((row) => row.tags?.length && !isRestrictedGuildMeeting(row))
    .slice(0, 6);
  const current = await Promise.all(
    candidates.map((row) =>
      getMeetingHistoryService(guildId, row.channelId_timestamp, signal),
    ),
  );
  const readers: MeetingAccessContext = new Map();
  const rows = [];
  for (const row of current) {
    signal.throwIfAborted();
    if (
      !row ||
      row.archivedAt ||
      row.status === "cancelled" ||
      isRestrictedGuildMeeting(row)
    )
      continue;
    if (
      await ensureUserCanAccessMeeting({
        purpose: "browse",
        guildId,
        userId,
        meeting: row,
        accessContext: readers,
      })
    )
      rows.push(row);
  }
  return topTags(rows, 8);
}

async function getTagSuggestionHint(guildId: string, userId: string) {
  const signal = AbortSignal.timeout(650);
  try {
    const top = await waitForAbortable(signal, () =>
      readTagSuggestions(guildId, userId, signal),
    );
    if (top.length) return (" | Common tags: " + top.join(", ")).slice(0, 90);
  } catch (error) {
    if (!signal.aborted) console.warn("Could not load tag suggestions", error);
  }
  return "";
}

export async function handleEditTagsButton(interaction: ButtonInteraction) {
  const meeting = meetingForTagControl(
    interaction.guildId,
    interaction.message.id,
  );
  if (!meeting) {
    await interaction.reply(inactiveTagsControl);
    return;
  }
  const currentTags = meeting.tags?.join(", ") ?? "";
  const basePlaceholder = currentTags.length
    ? currentTags
    : "e.g., sprint, ttrpg, Q1-planning";

  const hint = interaction.guildId
    ? await getTagSuggestionHint(interaction.guildId, interaction.user.id)
    : "";
  const textInput = new TextInputBuilder()
    .setCustomId(TAG_INPUT_ID)
    .setLabel("Tags (comma-separated)")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(false)
    .setPlaceholder(basePlaceholder + hint);

  const modal = new ModalBuilder()
    .setCustomId(TAG_MODAL_ID)
    .setTitle("Edit Tags")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(textInput),
    );

  await interaction.showModal(modal);
}

export async function handleEditTagsModal(
  interaction: ModalSubmitInteraction,
): Promise<void> {
  const meeting = interaction.isFromMessage()
    ? meetingForTagControl(interaction.guildId, interaction.message.id)
    : null;
  if (!meeting) {
    await interaction.reply(inactiveTagsControl);
    return;
  }

  const raw = interaction.fields.getTextInputValue(TAG_INPUT_ID);
  const tags = normalizeTags(parseTags(raw)) || [];
  meeting.tags = tags.length ? tags : undefined;

  await updateStartMessageTags(meeting);

  await interaction.reply({
    content: tags.length ? `Tags updated: ${tags.join(", ")}` : "Tags cleared.",
    ephemeral: true,
  });
}

export async function handleEditTagsHistoryButton(
  interaction: ButtonInteraction,
) {
  const parts = interaction.customId.split(":");
  const encoded = parts[2];
  const channelIdTimestamp = Buffer.from(encoded, "base64").toString("utf-8");

  const history = await readSavedMeetingForInteraction(
    interaction,
    channelIdTimestamp,
  );
  if (!history) return;
  const currentTags = history.tags?.join(", ") ?? "";

  const modal = new ModalBuilder()
    .setCustomId(`${TAG_HISTORY_PREFIX}_modal:${encoded}`)
    .setTitle("Edit Meeting Tags")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId(TAG_INPUT_ID)
          .setLabel("Tags (comma-separated)")
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(false)
          .setPlaceholder(
            currentTags.length
              ? currentTags
              : "e.g., sprint, ttrpg, Q1-planning",
          ),
      ),
    );

  await interaction.showModal(modal);
}

export async function handleEditTagsHistoryModal(
  interaction: ModalSubmitInteraction,
): Promise<void> {
  const [, encoded] = interaction.customId.split(":");
  const channelIdTimestamp = Buffer.from(encoded, "base64").toString("utf-8");
  const history = await readSavedMeetingForInteraction(
    interaction,
    channelIdTimestamp,
  );
  if (!history) return;

  const raw = interaction.fields.getTextInputValue(TAG_INPUT_ID);
  const tags = normalizeTags(parseTags(raw)) || [];

  const updated = await updateMeetingTagsService(
    interaction.guildId!,
    channelIdTimestamp,
    tags,
    history.accessVersion ?? 0,
  );
  if (!updated) {
    await interaction.reply({
      content: "Meeting changed. Reopen the meeting and try again.",
      ephemeral: true,
    });
    return;
  }

  await interaction.reply({
    content: tags.length ? `Tags updated: ${tags.join(", ")}` : "Tags cleared.",
    ephemeral: true,
  });
}

async function updateStartMessageTags(meeting: ReturnType<typeof getMeeting>) {
  if (!meeting || !meeting.startMessageId) return;
  try {
    const message = await meeting.textChannel.messages.fetch(
      meeting.startMessageId,
    );
    const embed = message.embeds[0];
    if (!embed) return;

    const fields = embed.data.fields ?? [];
    const filtered = fields.filter((f) => f.name !== "Tags");
    if (meeting.tags && meeting.tags.length > 0) {
      filtered.push({
        name: "Tags",
        value: meeting.tags.join(", "),
        inline: true,
      });
    }

    await message.edit({
      embeds: [
        {
          ...embed.data,
          fields: filtered,
        },
      ],
      components: message.components,
    });
  } catch (e) {
    console.warn("Could not update start message tags", e);
  }
}
