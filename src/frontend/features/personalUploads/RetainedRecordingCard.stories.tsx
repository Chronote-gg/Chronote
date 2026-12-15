import type { Meta, StoryObj } from "@storybook/react";
import { expect, userEvent, within } from "storybook/test";
import {
  RetainedRecordingCard,
  type RetainedRecording,
} from "../../../../apps/desktop/src/RetainedRecordingCard";

const retained = {
  recordingId: "original-recording",
  confirmDestination: false,
  startedAt: "2026-06-15T12:00:00.000Z",
  stoppedAt: "2026-06-15T12:10:00.000Z",
  retainedAt: "2026-06-15T12:10:00.000Z",
  title: "Saved planning call",
  tags: ["planning"],
  status: "paused",
  errorMessage:
    "This draft is preserved and paused. Recovery is not available yet.",
  localPath: "C:\\Recordings\\original-recording",
  sources: [
    {
      sourceId: "owner_mic",
      kind: "owner_mic",
      label: "Me",
      fileSize: 1048576,
      segmentCount: 10,
      uploadedSegmentCount: 8,
    },
  ],
} satisfies RetainedRecording;

const meta: Meta<typeof RetainedRecordingCard> = {
  title: "Desktop/RetainedRecordingCard",
  component: RetainedRecordingCard,
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 360, padding: 16 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    busy: false,
    destination: { name: "Example account", service: "example.test" },
    isRecording: false,
    runningAction: null,
    onRetry: () => undefined,
    onOpen: () => undefined,
    onDelete: () => undefined,
    retained,
  },
};

export default meta;
type Story = StoryObj<typeof RetainedRecordingCard>;
export const Paused = {
  tags: ["paused-draft"],
  args: { retained },
  play: async ({ canvasElement }) => {
    const card = within(canvasElement);
    await expect(
      card.getByRole("button", { name: "Retry upload" }),
    ).toBeDisabled();
    await expect(card.getByText(/preserved and paused/)).toBeVisible();
  },
} satisfies Story;
export const PausedMobile: Story = {
  ...Paused,
  tags: ["paused-draft"],
  args: {
    ...Paused.args,
    retained: {
      ...Paused.args.retained,
      title:
        "Saved planning call about next quarter's research and release schedule",
      localPath:
        "C:\\Users\\Visual Tester\\AppData\\Roaming\\gg.chronote.desktop\\recordings\\2026-06-15T12-00-00-original-recording-00000000-0000-4000-8000-000000000001",
    },
  },
};

export const PartlyUploaded: Story = {
  args: { retained: unconfirmedMeeting(8) },
  play: async ({ canvasElement }) => {
    const card = within(canvasElement);
    await expect(card.getByText(/^Started$/)).toHaveTextContent(
      new Date(retained.startedAt).toLocaleString(),
    );
    await expect(
      card.getByText(/8 of 10 audio segments confirmed/),
    ).toBeVisible();
    await expect(
      card.getByRole("button", { name: "Retry upload" }),
    ).toBeEnabled();
  },
};

function unconfirmedMeeting(uploadedSegmentCount: number): RetainedRecording {
  return {
    ...retained,
    status: "failed_upload",
    errorMessage: null,
    sources: retained.sources.map((source) => ({
      ...source,
      uploadedSegmentCount,
    })),
  };
}

export const NoConfirmedAudio: Story = {
  args: { retained: unconfirmedMeeting(0) },
  play: async ({ canvasElement }) => {
    const card = within(canvasElement);
    await expect(card.getByText(/Audio saved on this computer/)).toBeVisible();
    await expect(
      card.getByRole("button", { name: "Retry upload" }),
    ).toBeEnabled();
  },
};

export const AwaitingMeetingConfirmation: Story = {
  args: { retained: unconfirmedMeeting(10) },
  play: async ({ canvasElement }) => {
    const card = within(canvasElement);
    await expect(
      card.getByText("Audio uploaded. Retry to confirm the meeting."),
    ).toBeVisible();
    await expect(
      card.getByRole("button", { name: "Retry upload" }),
    ).toBeEnabled();
  },
};

export const ConfirmAccount: Story = {
  args: {
    retained: {
      ...retained,
      status: "failed_upload",
      errorMessage: null,
      confirmDestination: true,
    },
  },
  play: async ({ canvasElement }) => {
    const card = within(canvasElement);
    await userEvent.click(card.getByRole("button", { name: "Retry upload" }));
    const dialog = card.getByRole("dialog", { name: "Confirm upload account" });
    await expect(dialog.querySelector("time")).toHaveAttribute(
      "datetime",
      retained.startedAt,
    );
    await expect(dialog).toHaveTextContent("Example account");
    await expect(dialog).toHaveTextContent("example.test");
    await userEvent.click(card.getByRole("button", { name: "Cancel" }));
    await expect(card.queryByRole("dialog")).toBeNull();
  },
};

export const MissingStart: Story = {
  args: { retained: { ...unconfirmedMeeting(0), startedAt: "" } },
  play: async ({ canvasElement }) => {
    const card = within(canvasElement);
    await expect(card.getByText(/^Saved$/)).toHaveTextContent(
      new Date(retained.retainedAt).toLocaleString(),
    );
  },
};

export const MissingDates: Story = {
  args: { retained: { ...retained, startedAt: "", retainedAt: "unknown" } },
  play: async ({ canvasElement }) => {
    const card = within(canvasElement);
    await expect(card.getByText("Start time unavailable")).toBeVisible();
  },
};

export const CheckFolder: Story = {
  args: {
    retained: {
      ...retained,
      status: "files_only",
      title: null,
      errorMessage: null,
      tags: [],
      sources: [],
    },
  },
  play: async ({ canvasElement }) => {
    const card = within(canvasElement);
    await expect(card.getByText("Check recording folder")).toBeVisible();
    await expect(
      card.getByRole("button", { name: "Open folder" }),
    ).toBeEnabled();
    await expect(card.queryByRole("button", { name: "Delete" })).toBeNull();
    await expect(
      card.queryByRole("button", { name: "Retry upload" }),
    ).toBeNull();
  },
};

export const AlreadySubmitted: Story = {
  args: {
    retained: {
      ...retained,
      status: "uploaded_cleanup_failed",
      errorMessage:
        "Upload received. The local files are still on this computer.",
      sources: retained.sources.map((source) => ({
        ...source,
        uploadedSegmentCount: source.segmentCount,
      })),
    },
  },
  play: async ({ canvasElement }) => {
    const card = within(canvasElement);
    await expect(card.getByText(/upload received/i)).toBeVisible();
    await expect(
      card.queryByRole("button", { name: "Retry upload" }),
    ).toBeNull();
    await expect(
      card.getByRole("button", { name: "Open folder" }),
    ).toBeEnabled();
    await userEvent.click(card.getByRole("button", { name: "Delete" }));
    const confirm = card.getByRole("dialog");
    await expect(confirm.querySelector("time")).toHaveAttribute(
      "datetime",
      retained.startedAt,
    );
    await expect(confirm).toHaveTextContent("keeps the meeting in Chronote");
    await expect(confirm).not.toHaveTextContent("only copy");
    await userEvent.click(card.getByRole("button", { name: "Keep files" }));
    await expect(card.queryByRole("dialog")).toBeNull();
  },
};
