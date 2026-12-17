import type { Meta, StoryObj } from "@storybook/react";
import { useState, type ComponentProps } from "react";
import { expect, userEvent, within } from "storybook/test";

import { MeetingAccessRosterStatus } from "./MeetingAccessRosterStatus";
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
  readers: { mode: "selected", roleIds: [], userIds: ["1", "2"] },
  recorded: members,
  restricted: true,
  members: members.slice(0, 2),
  version: 1,
  serverRules: {
    policy: {
      revision: 1,
      attendees: true,
      portal: { mode: "all" },
      channelAccess: { mode: "off" },
    },
    channel: { roleIds: [], revision: 0 },
    requiresNotesChannelAccess: true,
  },
};

type EditorArgs = Extract<
  ComponentProps<typeof MeetingAccessModal>,
  { state: MeetingAccessState }
>;

function PickerStory(args: EditorArgs) {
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
}

const meta = {
  title: "Meetings/Manage Access",
  tags: ["meeting-access"],
  parameters: { layout: "fullscreen" },
  component: PickerStory,
  args: {
    state,
    input: { serverId: "server", meetingId: "voice#time" },
    roles: [{ id: "reader", name: "Team leads" }],
    matches: [],
    search: "",
    searching: false,
    searchFailed: false,
    saving: false,
    onSearch: () => undefined,
    onSave: () => undefined,
    onClose: () => undefined,
  },
} satisfies Meta<typeof PickerStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Inherited: Story = {
  args: {
    state: {
      ...state,
      restricted: false,
      members: [],
      readers: { mode: "inherit", userIds: [], roleIds: [] },
      version: 0,
      serverRules: {
        policy: {
          revision: 1,
          attendees: false,
          portal: { mode: "all" },
          channelAccess: { mode: "all" },
        },
        channel: { revision: 1, roleIds: ["reader"] },
        requiresNotesChannelAccess: true,
      },
    },
  },
};

export const SearchMobile: Story = {
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body).getByRole("dialog");
    const picker = within(dialog).getByRole("combobox", {
      name: "Selected people",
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

export const MemberPillHover: Story = {
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body).getByRole("dialog");
    await userEvent.hover(
      within(dialog).getByRole("button", { name: "Remove Hannah Ortiz" }),
    );
  },
};

export const Restore: Story = {
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body).getByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("radio", { name: "Add readers" }),
    );
    await expect(
      within(dialog).getByText(/won’t repost Discord notes/),
    ).toBeVisible();
  },
};

function rosterStory(message?: string) {
  return (
    <MeetingAccessModal
      onClose={() => undefined}
      rosterStatus={
        <MeetingAccessRosterStatus
          message={message}
          onRetry={() => undefined}
          onClose={() => undefined}
        />
      }
    />
  );
}

export const DeliveryPending: Story = {
  render: () =>
    rosterStory(
      "Meeting access is temporarily unavailable. Try again shortly.",
    ),
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body).getByRole("dialog");
    await expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Meeting access is temporarily unavailable",
    );
  },
};

export const LoadingRoster: Story = {
  render: () => rosterStory(),
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body).getByRole("dialog");
    await expect(within(dialog).getByRole("status")).toHaveTextContent(
      "Loading meeting members",
    );
    await expect(
      within(dialog).queryByRole("button", { name: "Save access" }),
    ).not.toBeInTheDocument();
  },
};

export const SaveRateLimitedMobile: Story = {
  args: {
    saveError: "Discord member verification is busy. Try again shortly.",
  },
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body).getByRole("dialog");
    await expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Discord member verification is busy",
    );
  },
};
