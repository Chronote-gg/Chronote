import type { Meta, StoryObj } from "@storybook/react";
import { expect, userEvent, within } from "storybook/test";
import { SampleQuestion } from "./SampleQuestion";
import styles from "./Landing.module.css";

const meta: Meta<typeof SampleQuestion> = {
  title: "Home/Meeting question",
  component: SampleQuestion,
  decorators: [
    (Story) => (
      <div
        className={styles.landing + " dark"}
        data-brand="chronote"
        style={{ minHeight: 390, padding: 16 }}
      >
        <div style={{ maxWidth: 530, marginInline: "auto" }}>
          <Story />
        </div>
      </div>
    ),
  ],
};
export default meta;
type Story = StoryObj<typeof SampleQuestion>;

export const Keyboard: Story = {
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    const field = view.getByRole("textbox");
    await userEvent.click(field);
    await userEvent.keyboard("{End}{ArrowUp}");
    await expect(
      view.getByRole("option", { selected: true }),
    ).toHaveTextContent("casual");
    await userEvent.keyboard("{Enter}");
    const stop = await view.findByRole("button", { name: "Stop" });
    await userEvent.click(stop);
    await expect(view.queryByText("Checking notes")).not.toBeInTheDocument();
    await expect(field).toHaveValue("What did @morgan say in #casual?");
  },
};

export const NoMatchesMobile: Story = {
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    const field = view.getByRole("textbox");
    await userEvent.clear(field);
    await userEvent.type(field, "Check #missing");
    await expect(view.getByText("No matching channels")).toBeVisible();
    await userEvent.keyboard("{ArrowDown}{Escape}");
    await expect(view.queryByRole("listbox")).not.toBeInTheDocument();
    await expect(field).toHaveFocus();
    await expect(field).toHaveValue("Check #missing");
  },
};
