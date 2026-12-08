/** @jest-environment node */
import type { ButtonInteraction, ModalSubmitInteraction } from "discord.js";
import {
  handleEditTagsButton,
  handleEditTagsModal,
} from "../../src/commands/tags";
import { getMeeting } from "../../src/meetings";
import type { MeetingData } from "../../src/types/meeting-data";

jest.mock("../../src/meetings", () => ({ getMeeting: jest.fn() }));
jest.mock("../../src/services/meetingHistoryService", () => ({
  listRecentMeetingsForGuildService: jest.fn(async () => []),
}));

const activeMeeting = () =>
  ({ startMessageId: "active-card", tags: ["current"] }) as MeetingData;

test("an old recording card cannot open a tag editor in a new meeting", async () => {
  jest.mocked(getMeeting).mockReturnValue(activeMeeting());
  const click = {
    guildId: "guild",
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
