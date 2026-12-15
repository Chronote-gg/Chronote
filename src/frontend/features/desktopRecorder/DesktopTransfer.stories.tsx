import type { Meta, StoryObj } from "@storybook/react";
import { expect, fn, userEvent, within } from "storybook/test";
import {
  TransferPage,
  RecorderUnavailable,
} from "../../../../apps/desktop/src/TransferStatus";
import "../../../../apps/desktop/src/styles.css";

const meta = {
  title: "Desktop/Transfer",
  component: TransferPage,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <main className="app-shell">
        <Story />
      </main>
    ),
  ],
  args: { title: "Design review", phase: "stopping", onError: fn() },
} satisfies Meta<typeof TransferPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Stopping: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Waiting for the microphone and system audio to stop.",
    );
    await expect(canvas.queryByText("Stopped")).not.toBeInTheDocument();
    await expect(canvas.queryByRole("meter")).not.toBeInTheDocument();
  },
};

export const SendingAudio: Story = {
  args: { phase: "uploading" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Recording stopped.",
    );
    await expect(canvas.getByText("Upload")).toHaveAttribute(
      "aria-current",
      "step",
    );
    await expect(
      canvas.getByRole("button", { name: "Minimize Chronote" }),
    ).toBeEnabled();
    await expect(
      canvas.queryByText("Upload received."),
    ).not.toBeInTheDocument();
  },
};

export const Reconnecting: Story = {
  args: { title: "", phase: "restoring" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading")).toHaveTextContent(
      "Finishing your upload",
    );
    await expect(
      canvas.queryByRole("button", { name: "Record" }),
    ).not.toBeInTheDocument();
    await expect(canvas.queryByText("Stopped")).not.toBeInTheDocument();
  },
};

const retry = fn();
export const StatusUnavailable: Story = {
  render: () => <RecorderUnavailable retry={retry} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "A recording or upload may still be in progress.",
    );
    await userEvent.click(
      canvas.getByRole("button", { name: "Check recorder" }),
    );
    await expect(retry).toHaveBeenCalledTimes(1);
  },
};
