/** @jest-environment node */
import type { MeetingData } from "../../src/types/meeting-data";
import {
  publishLiveMeetingDescription,
  waitForLiveDescriptionEdit,
} from "../../src/services/liveMeetingDescriptionMessage";
import { createDiscordMessageTransport } from "../../src/services/discordMessageEditor";
import { resolveServerMeetingArtifactAccess } from "../../src/services/meetingArtifactAccessService";
import { writeStartMessageId } from "../../src/services/meetingStartMessage";

jest.mock("../../src/services/discordMessageEditor", () => ({
  ...jest.requireActual("../../src/services/discordMessageEditor"),
  createDiscordMessageTransport: jest.fn(),
}));
jest.mock("../../src/services/meetingArtifactAccessService");
jest.mock("../../src/services/meetingStartMessage");

const getMessage = jest.fn();
const updateMessage = jest.fn();
const write = jest.mocked(writeStartMessageId);
const meeting = () =>
  ({
    guildId: "123",
    meetingId: "trial",
    startMessageId: "456",
    textChannel: { id: "789" },
  }) as MeetingData;

beforeEach(() => {
  jest.resetAllMocks();
  jest
    .mocked(createDiscordMessageTransport)
    .mockReturnValue({ getMessage, updateMessage } as unknown as ReturnType<
      typeof createDiscordMessageTransport
    >);
  jest
    .mocked(resolveServerMeetingArtifactAccess)
    .mockResolvedValue({
      transcriptAccessEnabled: true,
      audioAccessEnabled: true,
    });
  getMessage.mockResolvedValue({
    id: "456",
    channel_id: "789",
    author: { id: "123", bot: true },
    content: "",
    attachments: [],
    embeds: [
      {
        title: "Meeting Started",
        fields: [{ name: "Tip", value: "Existing controls" }],
      },
    ],
    components: [{ components: [{ custom_id: "end_meeting" }] }],
  });
  write.mockResolvedValue(true);
});

async function waitForPatch() {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

test("edits only the embeds, waits for the PATCH at stop, and restores the start destination after acknowledgement", async () => {
  const current = meeting();
  let acknowledge!: (confirmed: boolean) => void;
  updateMessage.mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        acknowledge = resolve;
      }),
  );
  publishLiveMeetingDescription(current, "The group picked Oak Lift.");
  await waitForPatch();
  expect(write.mock.calls[0][1]).toBe("");
  expect(updateMessage.mock.calls[0][0].payload).toEqual({
    embeds: [
      {
        title: "Meeting Started",
        fields: [
          { name: "Tip", value: "Existing controls" },
          { name: "Meeting so far", value: "The group picked Oak Lift." },
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  });
  current.finishing = true;
  const settled = jest.fn();
  const stop = waitForLiveDescriptionEdit(current).then(settled);
  await waitForPatch();
  expect(settled).not.toHaveBeenCalled();
  acknowledge(true);
  await stop;
  expect(write.mock.calls.map((call) => call[1])).toEqual(["", "456"]);
  expect(settled).toHaveBeenCalledTimes(1);
});

test("a lost PATCH acknowledgement keeps the old card retired", async () => {
  const current = meeting();
  const warning = jest.spyOn(console, "warn").mockImplementation(() => {});
  try {
    updateMessage.mockRejectedValue(new Error("Connection lost"));
    publishLiveMeetingDescription(current, "New preview.");
    await waitForPatch();
    await waitForLiveDescriptionEdit(current);
    expect(write.mock.calls.map((call) => call[1])).toEqual([""]);
    expect(current.startMessageId).toBeUndefined();
  } finally {
    warning.mockRestore();
  }
});

test("a transcript restriction prevents Discord publishing", async () => {
  jest
    .mocked(resolveServerMeetingArtifactAccess)
    .mockResolvedValue({
      transcriptAccessEnabled: false,
      audioAccessEnabled: true,
    });
  publishLiveMeetingDescription(meeting(), "Private preview.");
  await waitForPatch();
  expect(getMessage).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});
