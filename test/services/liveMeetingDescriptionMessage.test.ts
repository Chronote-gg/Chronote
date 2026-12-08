/** @jest-environment node */
import type { MeetingData } from "../../src/types/meeting-data";
import { publishLiveMeetingDescription } from "../../src/services/liveMeetingDescriptionMessage";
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
  jest.mocked(resolveServerMeetingArtifactAccess).mockResolvedValue({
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
  const stop = current.liveDescriptionEdit!.then(settled);
  await waitForPatch();
  expect(settled).not.toHaveBeenCalled();
  acknowledge(true);
  await stop;
  expect(write.mock.calls.map((call) => call[1])).toEqual(["", "456"]);
  expect(settled).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[1][3]).not.toBe(write.mock.calls[0][3]);
  expect(write.mock.calls[1][3]).not.toBe(
    updateMessage.mock.calls[0][0].signal,
  );
});

test("an ambiguous preview leaves recording controls and later previews active but retires the delivery destination", async () => {
  const current = meeting();
  const warning = jest.spyOn(console, "warn").mockImplementation(() => {});
  try {
    updateMessage.mockRejectedValueOnce(new Error("Connection lost"));
    publishLiveMeetingDescription(current, "New preview.");
    await waitForPatch();
    await current.liveDescriptionEdit;
    expect(write.mock.calls.map((call) => call[1])).toEqual([""]);
    expect(current.startMessageId).toBe("456");
    expect(current.retiredStartMessageId).toBe("456");

    updateMessage.mockResolvedValue(true);
    publishLiveMeetingDescription(current, "Later preview.");
    await waitForPatch();
    await current.liveDescriptionEdit;
    expect(updateMessage).toHaveBeenCalledTimes(2);
    expect(write.mock.calls.map((call) => call[1])).toEqual([""]);
    expect(current.retiredStartMessageId).toBe("456");
  } finally {
    warning.mockRestore();
  }
});

test("a transcript restriction prevents Discord publishing", async () => {
  jest.mocked(resolveServerMeetingArtifactAccess).mockResolvedValue({
    transcriptAccessEnabled: false,
    audioAccessEnabled: true,
  });
  publishLiveMeetingDescription(meeting(), "Private preview.");
  await waitForPatch();
  expect(getMessage).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

test("a cleared preview removes its field after an earlier publication finishes", async () => {
  const current = meeting();
  let acknowledge!: (confirmed: boolean) => void;
  updateMessage
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          acknowledge = resolve;
        }),
    )
    .mockResolvedValueOnce(true);
  publishLiveMeetingDescription(current, "Initial preview.");
  await waitForPatch();
  const [{ payload }] = updateMessage.mock.calls[0];
  getMessage.mockResolvedValueOnce({
    ...(await getMessage()),
    embeds: payload.embeds,
  });
  publishLiveMeetingDescription(current, undefined);
  expect(updateMessage).toHaveBeenCalledTimes(1);
  acknowledge(true);
  await waitForPatch();
  expect(updateMessage.mock.calls[1][0].payload.embeds[0].fields).toEqual([
    { name: "Tip", value: "Existing controls" },
  ]);
});
