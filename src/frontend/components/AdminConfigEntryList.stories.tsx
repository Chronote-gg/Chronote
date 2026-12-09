import type { Meta, StoryObj } from "@storybook/react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { buildModelSelectionEntries } from "../../config/configEntryBuilders";
import { AdminConfigEntryList } from "./AdminConfigEntryList";

const entries = buildModelSelectionEntries();
const meta = {
  title: "Settings/Global configuration",
  component: AdminConfigEntryList,
  tags: ["global-model-settings"],
  args: {
    entries,
    valuesByKey: new Map(),
    localValues: Object.fromEntries(
      entries.map((entry) => [entry.key, entry.defaultValue]),
    ),
    localModes: {},
    disabled: false,
    onModeChange: fn(),
    onValueChange: fn(),
    onDirty: fn(),
  },
} satisfies Meta<typeof AdminConfigEntryList>;
export default meta;

export const Models: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Models" }));
    for (const entry of entries) {
      await waitFor(() =>
        expect(canvas.getByText(entry.label, { exact: true })).toBeVisible(),
      );
    }
  },
};

export const UnavailableModel: StoryObj<typeof meta> = {
  args: { unavailableModelPins: ["gpt-5-nano (Image caption model)"] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("Saved models unavailable")).toBeVisible();
    await expect(canvas.getByText(/gpt-5-nano/)).toBeVisible();
  },
};
