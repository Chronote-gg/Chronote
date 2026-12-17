/** @jest-environment node */
import type { ButtonInteraction, ModalSubmitInteraction } from "discord.js";
import {
  handleEditTagsButton,
  handleEditTagsHistoryButton,
  handleEditTagsModal,
} from "../../src/commands/tags";
import { ensureUserCanAccessMeeting } from "../../src/services/meetingAccessService";
jest.mock("../../src/services/meetingAccessService", () => ({
  ensureUserCanAccessMeeting: jest.fn(),
}));
import { getMeeting } from "../../src/meetings";
import type { MeetingData } from "../../src/types/meeting-data";

jest.mock("../../src/meetings", () => ({ getMeeting: jest.fn() }));
jest.mock("../../src/services/meetingHistoryService", () => ({
  getMeetingHistoryService: jest.fn(async () => ({
    guildId: "guild",
    tags: ["private"],
  })),
  listRecentMeetingsForGuildService: jest.fn(async () => []),
}));

const activeMeeting = () =>
  ({ startMessageId: "active-card", tags: ["current"] }) as MeetingData;

test("an old recording card cannot open a tag editor in a new meeting", async () => {
  jest.mocked(getMeeting).mockReturnValue(activeMeeting());
  const click = {
    guildId: "guild",
    user: { id: "reader" },
    message: { id: "old-card" },
    showModal: jest.fn(),
    reply: jest.fn(),
  };
  await handleEditTagsButton(click as unknown as ButtonInteraction);
  expect(click.showModal).not.toHaveBeenCalled();
  expect(click.reply).toHaveBeenCalledWith(
    expect.objectContaining({ ephemeral: true }),
  );
  await handleEditTagsButton({
    ...click,
    message: { id: "active-card" },
  } as unknown as ButtonInteraction);
  expect(click.showModal).toHaveBeenCalledTimes(1);
});

test("a tag modal opened from an older recording card cannot write to the active meeting", async () => {
  const meeting = activeMeeting();
  jest.mocked(getMeeting).mockReturnValue(meeting);
  const submit = {
    guildId: "guild",
    message: { id: "old-card" },
    isFromMessage: () => true,
    reply: jest.fn(),
  };
  await handleEditTagsModal(submit as unknown as ModalSubmitInteraction);
  expect(meeting.tags).toEqual(["current"]);
  expect(submit.reply).toHaveBeenCalledWith(
    expect.objectContaining({ ephemeral: true }),
  );
});

test("rechecks saved tag editors even if the summary is visible", async () => {
  const interaction = {
    guildId: "guild",
    user: { id: "reader" },
    customId:
      "edit_tags_history:button:" +
      Buffer.from("voice#time").toString("base64"),
    showModal: jest.fn(),
    reply: jest.fn(),
  };
  const open = () =>
    handleEditTagsHistoryButton(interaction as unknown as ButtonInteraction);
  jest
    .mocked(ensureUserCanAccessMeeting)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(true);
  await open();
  expect(interaction.showModal).not.toHaveBeenCalled();
  expect(interaction.reply).toHaveBeenCalledWith({
    content: "Meeting not found.",
    ephemeral: true,
  });
  await open();
  expect(interaction.showModal).toHaveBeenCalledTimes(1);
  expect(ensureUserCanAccessMeeting).toHaveBeenCalledWith(
    expect.objectContaining({
      purpose: "browse",
      userId: "reader",
      guildId: "guild",
    }),
  );
});
