import type { ButtonInteraction, ModalSubmitInteraction } from "discord.js";
import { getMeetingHistoryService } from "../services/meetingHistoryService";
import { ensureUserCanAccessMeeting } from "../services/meetingAccessService";

export async function readSavedMeetingForInteraction(
  interaction: ButtonInteraction | ModalSubmitInteraction,
  historyId: string,
) {
  const history = interaction.guildId
    ? await getMeetingHistoryService(interaction.guildId, historyId)
    : undefined;
  if (
    history &&
    interaction.guildId &&
    (await ensureUserCanAccessMeeting({
      purpose: "browse",
      guildId: interaction.guildId,
      meeting: history,
      userId: interaction.user.id,
    }))
  )
    return history;
  await interaction.reply({ content: "Meeting not found.", ephemeral: true });
}
