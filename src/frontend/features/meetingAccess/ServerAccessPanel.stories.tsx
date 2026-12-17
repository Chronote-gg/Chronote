import type { Meta, StoryObj } from "@storybook/react";
import { expect, userEvent, within } from "storybook/test";
import { SimpleGrid } from "@mantine/core";
import { ServerAccessForm } from "./ServerAccessPanel";
import { VoiceChannelReadersForm } from "./VoiceChannelReadersPanel";
import { PreviewDecision } from "./MeetingAccessPreview";
import type { ServerAccessPolicy } from "../../../services/serverAccessPolicy";

const defaults: ServerAccessPolicy = {
  revision: 1,
  portal: { mode: "all" },
  attendees: true,
  channelAccess: { mode: "off" },
};
const roles = [
  { id: "review", name: "Meeting reviewers" },
  { id: "hosts", name: "Hosts" },
];
const meta = {
  title: "Meetings/Server Access",
  tags: ["meeting-access"],
  component: ServerAccessForm,
  args: {
    policy: defaults,
    roles,
    channelCount: 0,
    busy: false,
    onSave: () => undefined,
  },
} satisfies Meta<typeof ServerAccessForm>;
export default meta;
type Story = StoryObj<typeof meta>;

export const DefaultAudience: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("checkbox", { name: /Recorded attendees/ }),
    ).toBeChecked();
    const gate = canvas.getByLabelText("Who can browse the portal?");
    await expect(gate).toHaveValue("all");
    await userEvent.selectOptions(gate, "roles");
    const save = canvas.getByRole("button", { name: "Save server access" });
    await expect(save).toBeDisabled();
    await userEvent.type(
      canvas.getByRole("combobox", { name: "Portal roles" }),
      "rev",
    );
    await userEvent.keyboard("{ArrowDown}{Enter}{Escape}");
    await expect(save).toBeEnabled();
    await expect(canvas.getByText(/past and future meetings/)).toBeVisible();
    await userEvent.click(
      canvas.getByRole("button", { name: "Discard changes" }),
    );
    await expect(gate).toHaveValue("all");
    await expect(save).toBeDisabled();
  },
};
export const DeletedRole: Story = {
  args: {
    policy: {
      ...defaults,
      channelAccess: { mode: "roles", roleIds: ["missing"] },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/Remove unavailable roles/)).toBeVisible();
    await userEvent.click(
      canvas.getByRole("checkbox", { name: /Recorded attendees/ }),
    );
    await expect(
      canvas.getByRole("button", { name: "Save server access" }),
    ).toBeDisabled();
  },
};
export const VoiceChannelReaders: Story = {
  render: () => (
    <VoiceChannelReadersForm
      roles={[{ id: "review", name: "Renamed reviewers" }]}
      readers={{ revision: 2, roleIds: ["review"] }}
      saving={false}
      onSave={() => undefined}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText("Renamed reviewers", {
        selector: ".mantine-Pill-label",
      }),
    ).toBeVisible();
    await userEvent.click(
      canvas.getByRole("button", { name: "Clear reader roles" }),
    );
    await expect(canvas.getByText("Past and future meetings")).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Save reader roles" }),
    ).toBeEnabled();
  },
};
export const VerifyMember: Story = {
  render: () => (
    <SimpleGrid cols={{ base: 1, sm: 2 }}>
      <PreviewDecision
        label="Now"
        decision={{
          verified: false,
          scope: "server",
          reasons: [],
          missing: [],
        }}
      />
      <PreviewDecision
        label="After saving"
        decision={{
          verified: true,
          scope: "meeting",
          reasons: ["meeting_allowlist", "meeting_role"],
          missing: [],
        }}
      />
    </SimpleGrid>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/Couldn’t verify/)).toBeVisible();
    await expect(canvas.getByText("Direct link only")).toBeVisible();
    await expect(canvas.getByText("Selected individually")).toBeVisible();
    await expect(
      canvas.getByText("Has a role selected on this meeting"),
    ).toBeVisible();
  },
};
