import type { ButtonInteraction, ModalSubmitInteraction } from "discord.js";
import { getMeetingHistoryService } from "../services/meetingHistoryService";
import {
  isExplicitMeetingReader,
  isRestrictedGuildMeeting,
} from "../utils/meetingVisibility";

export async function readSavedMeetingForInteraction(
  interaction: ButtonInteraction | ModalSubmitInteraction,
  historyId: string,
) {
  const history = interaction.guildId
    ? await getMeetingHistoryService(interaction.guildId, historyId)
    : undefined;
  if (
    history &&
    (!isRestrictedGuildMeeting(history) ||
      isExplicitMeetingReader(history, interaction.user.id))
  )
    return history;
  await interaction.reply({ content: "Meeting not found.", ephemeral: true });
}
