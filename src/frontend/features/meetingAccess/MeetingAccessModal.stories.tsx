import type { Meta, StoryObj } from "@storybook/react";
import { useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import {
  MeetingAccessModal,
  type MeetingAccessState,
} from "./MeetingAccessModal";

const members = [
  { id: "1", label: "Hannah Ortiz", username: "hannah" },
  { id: "2", label: "Kiran Singh", username: "kiran" },
  { id: "3", label: "Marisol Chen", username: "marisol" },
];

const state: MeetingAccessState = {
  manageable: true,
  restricted: true,
  members: members.slice(0, 2),
  version: 1,
};

const meta = {
  title: "Meetings/Manage Access",
  tags: ["meeting-access"],
  parameters: { layout: "fullscreen" },
  component: MeetingAccessModal,
  args: {
    state,
    matches: [],
    search: "",
    searching: false,
    searchFailed: false,
    saving: false,
    onSearch: () => undefined,
    onSave: () => undefined,
    onClose: () => undefined,
  },
  render: function PickerStory(args) {
    const [search, setSearch] = useState("");
    return (
      <MeetingAccessModal
        {...args}
        search={search}
        matches={members.filter((member) =>
          member.label.toLowerCase().includes(search.toLowerCase()),
        )}
        onSearch={setSearch}
      />
    );
  },
} satisfies Meta<typeof MeetingAccessModal>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Inherited: Story = {
  args: { state: { ...state, restricted: false, version: 0 } },
};

export const SearchMobile: Story = {
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body).getByRole("dialog");
    const picker = within(dialog).getByRole("combobox", {
      name: "Members with access",
    });
    await userEvent.type(picker, "mar");
    await expect(
      within(dialog).getByRole("option", { name: /Marisol Chen/ }),
    ).toBeVisible();
  },
};

export const Restore: Story = {
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body).getByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("radio", { name: "Use current server rules" }),
    );
    await expect(
      within(dialog).getByText(/won’t repost Discord notes/),
    ).toBeVisible();
  },
};
