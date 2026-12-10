import type { Meta, StoryObj } from "@storybook/react";
import { useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import { MeetingAccessAvailability } from "./MeetingAccessAvailability";
import {
  MeetingAccessModal,
  type MeetingAccessState,
} from "./MeetingAccessModal";

const members = [
  { id: "1", label: "Hannah Ortiz", username: "hannah" },
  { id: "2", label: "Kiran Singh", username: "kiran" },
  {
    id: "3",
    label: "Marisol Chen",
    username: "marisol",
    avatarUrl: "/logo192.png",
  },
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
    const match = within(dialog).getByRole("option", { name: /Marisol Chen/ });
    await expect(match).toBeVisible();
    await expect(match.querySelector("img")).toHaveAttribute(
      "src",
      "/logo192.png",
    );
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

export const DeliveryPending: Story = {
  render: () => (
    <MeetingAccessAvailability
      manageable={false}
      checking={false}
      onRetry={() => undefined}
    />
  ),
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", { name: "Manage access" }),
    ).toBeDisabled();
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Meeting delivery is still in progress",
    );
  },
};

export const RateLimited: Story = {
  render: () => (
    <MeetingAccessAvailability
      errorCode="TOO_MANY_REQUESTS"
      checking={false}
      onRetry={() => undefined}
    />
  ),
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", { name: "Retry access check" }),
    ).toBeEnabled();
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Discord is rate limiting",
    );
  },
};
