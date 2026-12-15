import { expect, within } from "storybook/test";
import type { Meta, StoryObj } from "@storybook/react";
import {
  RecorderPanel,
  type RecorderPanelProps,
  type SourceSignal,
} from "../../../../apps/desktop/src/RecorderPanel";
import "../../../../apps/desktop/src/styles.css";

const readySignals: SourceSignal[] = [
  {
    id: "mic",
    label: "Mic",
    detail: "USB Podcast Mic",
    level: null,
    status: "ready",
  },
  {
    id: "system",
    label: "System/Other",
    detail: "Studio Headphones",
    level: null,
    status: "ready",
  },
];

const noop = () => undefined;

const baseArgs = {
  busy: false,
  error: null,
  isRecording: false,
  message: null,
  sourceSignals: readySignals,
  tags: "desktop, ux",
  title: "Design review",
  onStartRecording: noop,
  onStopAndUpload: noop,
  onTagsChange: noop,
  onTitleChange: noop,
} satisfies RecorderPanelProps;

const meta: Meta<typeof RecorderPanel> = {
  title: "Desktop/RecorderPanel",
  component: RecorderPanel,
  parameters: {
    layout: "fullscreen",
  },
  decorators: [
    (Story) => (
      <main className="app-shell">
        <Story />
      </main>
    ),
  ],
  args: baseArgs,
};

export default meta;

type Story = StoryObj<typeof RecorderPanel>;

export const Ready: Story = {};

export const CheckingRecorder: Story = {
  args: { busy: true, startState: "checking" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "recording or upload in progress",
    );
    await expect(
      canvas.getByRole("button", { name: "Checking…" }),
    ).toBeDisabled();
  },
};

export const StartingRecorder: Story = {
  args: { busy: true, startState: "starting" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText(/Connecting to your microphone/),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Starting…" }),
    ).toBeDisabled();
    await expect(canvas.queryByRole("timer")).not.toBeInTheDocument();
  },
};

export const FixLongTitle: Story = {
  args: { title: "x".repeat(101) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: "Record" })).toBeDisabled();
    await expect(canvas.getByRole("alert")).toHaveTextContent("100 characters");
  },
};

export const TooManyTags: Story = {
  args: { tags: Array.from({ length: 21 }, (_, i) => "tag-" + i).join(", ") },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("alert")).toHaveTextContent("20 tags");
    await expect(canvas.getByRole("button", { name: "Record" })).toBeDisabled();
  },
};

export const RecordingWithLevels: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("timer", { name: "Elapsed recording time" }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("meter", { name: "Mic signal level" }),
    ).toHaveAttribute("aria-valuenow", "76");
  },
  args: {
    isRecording: true,
    message: "Recording started.",
    sourceSignals: [
      {
        id: "mic",
        label: "Mic",
        detail: "USB Podcast Mic",
        level: 0.76,
        status: "recording",
      },
      {
        id: "system",
        label: "System/Other",
        detail: "Studio Headphones",
        level: 0.42,
        status: "recording",
      },
    ],
    startedAt: new Date(Date.now() - 75_000).toISOString(),
  },
};

export const CheckingForSignal: Story = {
  args: {
    isRecording: true,
    sourceSignals: [
      {
        id: "mic",
        label: "Mic",
        detail: "USB Podcast Mic",
        level: null,
        status: "checking",
      },
      {
        id: "system",
        label: "System/Other",
        detail: "Studio Headphones",
        level: null,
        status: "checking",
      },
    ],
    startedAt: new Date(Date.now() - 75_000).toISOString(),
  },
};

export const SilentMic: Story = {
  args: {
    isRecording: true,
    sourceSignals: [
      {
        id: "mic",
        label: "Mic",
        detail: "USB Podcast Mic",
        level: 0.02,
        status: "silent",
      },
      {
        id: "system",
        label: "System/Other",
        detail: "Studio Headphones",
        level: 0.58,
        status: "recording",
      },
    ],
    startedAt: new Date(Date.now() - 75_000).toISOString(),
  },
};

export const UnavailableSystemAudio: Story = {
  args: {
    error: "System output is unavailable. Choose another output in settings.",
    sourceSignals: [
      readySignals[0],
      {
        id: "system",
        label: "System/Other",
        detail: "No output device found",
        level: null,
        status: "unavailable",
      },
    ],
  },
};

export const CompactRecording: Story = {
  args: {
    ...RecordingWithLevels.args,
    tags: "standup",
    title: "Daily sync",
    variant: "compact",
  },
};
