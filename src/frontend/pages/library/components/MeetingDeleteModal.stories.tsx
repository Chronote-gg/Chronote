import type { Meta, StoryObj } from "@storybook/react";
import { expect, fn, userEvent, within } from "storybook/test";
import MeetingDeleteModal from "./MeetingDeleteModal";

const meta: Meta<typeof MeetingDeleteModal> = {
  title: "Library/MeetingDeleteModal",
  component: MeetingDeleteModal,
  args: {
    opened: true,
    pending: false,
    onClose: fn(),
    onConfirm: fn(),
  },
};

export default meta;

type Story = StoryObj<typeof MeetingDeleteModal>;

export const RequiresTypedConfirmation: Story = {
  play: async ({ args, canvasElement }) => {
    const screen = within(canvasElement.ownerDocument.body);
    const confirm = screen.getByRole("button", { name: "Delete permanently" });
    await expect(screen.getByText(/cannot be undone/)).toBeVisible();
    await expect(confirm).toBeDisabled();

    const input = screen.getByLabelText("Type DELETE to confirm");
    await userEvent.type(input, "delete");
    await expect(confirm).toBeDisabled();

    await userEvent.clear(input);
    await userEvent.type(input, "DELETE");
    await expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    await expect(args.onConfirm).toHaveBeenCalledTimes(1);
  },
};

export const Deleting: Story = {
  args: { pending: true },
  play: async ({ canvasElement }) => {
    const screen = within(canvasElement.ownerDocument.body);
    await expect(
      screen.getByLabelText("Type DELETE to confirm"),
    ).toBeDisabled();
    await expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  },
};
