import type { Meta, StoryObj } from "@storybook/react";
import { expect, within } from "storybook/test";
import { FilePicker } from "../../../../apps/desktop/src/MediaImport";
import "../../../../apps/desktop/src/styles.css";

const media = {
  file: {
    id: "example",
    name: "Weekly check-in.wav",
    size: 4_194_304,
    tags: [],
    confirming: false,
  },
  choose: async () => undefined,
  clear: async () => undefined,
  percent: 0,
};
const meta = {
  title: "Desktop/FilePicker",
  component: FilePicker,
  args: { locked: false, importing: false, media },
  decorators: [
    (Story) => (
      <div className="app-shell">
        <div className="ready-page import-page">
          <Story />
        </div>
      </div>
    ),
  ],
} satisfies Meta<typeof FilePicker>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Selected: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("Weekly check-in.wav")).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Change file" }),
    ).toBeEnabled();
    await expect(
      canvas.getByRole("button", { name: "Remove selection" }),
    ).toBeEnabled();
    await expect(canvas.queryByRole("progressbar")).toBeNull();
  },
};

export const DuringCapture: Story = {
  args: { locked: true, media: { ...media, file: undefined } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("button", { name: "Choose file" }),
    ).toBeDisabled();
    await expect(canvas.getByText(/500 MB/)).toBeVisible();
  },
};

export const Transferring: Story = {
  args: { locked: true, importing: true, media: { ...media, percent: 64 } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("progressbar", { name: "File upload" }),
    ).toHaveAttribute("value", "64");
    await expect(canvas.getByRole("status")).toHaveTextContent("64%");
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};

export const WaitingForConfirmation: Story = {
  args: { media: { ...media, file: { ...media.file, confirming: true } } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.queryByRole("button", { name: "Change file" }),
    ).toBeNull();
    await expect(
      canvas.getByRole("button", { name: "Remove selection" }),
    ).toBeEnabled();
  },
};
