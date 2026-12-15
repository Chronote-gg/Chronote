import type { Meta, StoryObj } from "@storybook/react";
import { expect, fn, userEvent, within } from "storybook/test";
import { AnswerFeedback } from "../../../../apps/desktop/src/AskFeedback";
import { ShareLink } from "../../../../apps/desktop/src/ShareLink";
import { CorrectionReview } from "../../../../apps/desktop/src/Corrections";
import { MeetingTools } from "../../../../apps/desktop/src/MeetingActions";
import { Recipients } from "../../../../apps/desktop/src/Recipients";
import type { DesktopMeetingDetails } from "../../../types/desktopMeetings";
import "../../../../apps/desktop/src/styles.css";
import "../../../../apps/desktop/src/actions.css";
import "../../../../apps/desktop/src/ask.css";

const details: DesktopMeetingDetails = {
  title: "Planning",
  notes: "The review is on Friday.",
  timestamp: "2026-01-08T10:00:00.000Z",
  duration: 600,
  status: "complete",
  personal: false,
  notesVersion: 1,
  askLinkAvailable: true,
  actionsAvailable: true,
  attendees: [],
  tags: [],
  transcriptEnabled: false,
  audioAvailable: false,
};
const item = { serverId: "workshop", id: "room#2026-01-08T10:00:00.000Z" };
const defaults = {
  kind: "server",
  policy: "server",
  visibility: "private",
  shareId: null,
  accessVersion: 4,
} as const;
const meta = {
  title: "Desktop/MeetingActions",
  component: ShareLink,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <main className="app-shell">
        <div className="action-frame">
          <div className="action-surface scroll">
            <section className="action-form">
              <Story />
            </section>
          </div>
        </div>
      </main>
    ),
  ],
  args: {
    item,
    state: defaults,
    origin: "https://example.invalid",
    transcript: false,
    save: fn(),
    busy: false,
    begin: fn(),
  },
} satisfies Meta<typeof ShareLink>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ServerOnly: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("radio", { name: "Anyone with the link" }),
    ).toBeDisabled();
    await userEvent.click(
      canvas.getByRole("radio", { name: "Server members" }),
    );
    await userEvent.click(
      canvas.getByRole("button", { name: "Review change" }),
    );
    await expect(canvas.getByText(/Transcript access is off/)).toBeVisible();
    await expect(args.save).not.toHaveBeenCalled();
    await userEvent.click(
      canvas.getByRole("button", { name: "Create server link" }),
    );
    await expect(args.save).toHaveBeenCalledWith({
      ...item,
      kind: "visibility",
      visibility: "server",
      accessVersion: 4,
      expectedShareId: null,
      acknowledgePublic: false,
    });
  },
};
export const PublicReview: Story = {
  args: { state: { ...defaults, policy: "public" }, transcript: true },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByLabelText("Anyone with the link"));
    const review = () => userEvent.click(canvas.getByText("Review change"));
    await review();
    const publish = () => canvas.getByText("Create public link");
    await expect(publish()).toBeDisabled();
    await userEvent.click(canvas.getByRole("checkbox"));
    await expect(publish()).toBeEnabled();
    await userEvent.click(canvas.getByText("Back"));
    await review();
    await expect(publish()).toBeDisabled();
    await expect(args.save).not.toHaveBeenCalled();
  },
};
export const RevokeAfterPolicyChange: Story = {
  args: {
    state: {
      ...defaults,
      visibility: "public",
      policy: "off",
      shareId: "example",
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByText("Copy share link")).not.toBeInTheDocument();
    await expect(canvas.getByLabelText("Server members")).toBeDisabled();
    await userEvent.click(canvas.getByLabelText("No share link"));
    await userEvent.click(canvas.getByText("Review change"));
    await expect(canvas.getByText("Revoke link")).toBeEnabled();
  },
};

export const PersonalRecipients: Story = {
  render: ({ save, busy, begin }) => (
    <Recipients
      item={{ serverId: "personal", id: "sample" }}
      state={{
        kind: "personal",
        revision: "one",
        userIds: ["123456"],
        guildIds: [],
      }}
      servers={[]}
      save={save}
      begin={begin}
      busy={busy}
      url="https://example.invalid/portal/meetings"
    />
  ),
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByLabelText("Remove person 123456"));
    await expect(canvas.getByText(/remove all shared access/)).toBeVisible();
    await userEvent.type(canvas.getByLabelText("Discord user ID"), "22222");
    await expect(canvas.getByText("Review changes")).toBeDisabled();
    await userEvent.click(canvas.getByText("Add"));
    await userEvent.click(canvas.getByText("Review changes"));
    await expect(
      canvas.getByRole("region", { name: "Remove access" }),
    ).toHaveTextContent("123456");
    await expect(
      canvas.getByRole("region", { name: "Give access" }),
    ).toHaveTextContent("22222");
    await expect(args.save).not.toHaveBeenCalled();
  },
};

export const DiscordActions: Story = {
  render: () => <MeetingTools meeting={details} openAsk={fn()} open={fn()} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    for (const name of [
      "Ask about this meeting",
      "Share meeting",
      "Suggest a correction",
    ]) {
      await expect(canvas.getByRole("button", { name })).toBeEnabled();
    }
  },
};

export const RateAnAnswer: Story = {
  render: () => (
    <AnswerFeedback
      disabled={false}
      refresh={fn()}
      save={async () => ({ saved: true })}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      canvas.getByRole("button", { name: "Mark answer needs work" }),
    );
    await userEvent.type(canvas.getByRole("textbox"), "Check the month.");
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(canvas.queryByRole("textbox")).not.toBeInTheDocument();
    await userEvent.click(
      canvas.getByRole("button", { name: "Mark answer helpful" }),
    );
    await expect(canvas.getByRole("textbox")).toHaveValue("");
    await userEvent.click(
      canvas.getByRole("button", { name: "Send feedback" }),
    );
    await expect(await canvas.findByRole("status")).toHaveTextContent(
      "Feedback saved.",
    );
  },
};

export const ExpiredProposal: Story = {
  render: () => (
    <CorrectionReview
      discord
      locked={false}
      busy={false}
      apply={fn()}
      revise={fn()}
      proposal={{
        changed: true,
        proposalId: "example",
        proposed: "Review on Thursday.",
        diff: "- Review on Friday.\n+ Review on Thursday.",
        expiresAtMs: 0,
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("status")).toHaveTextContent(/expired/);
    await expect(canvas.getByText("Apply correction")).toBeDisabled();
    await userEvent.click(canvas.getByText("Proposed notes"));
    await expect(
      canvas.getByRole("region", { name: "Proposed notes" }),
    ).toHaveTextContent("Thursday");
    await expect(canvas.getByText("Revise request")).toBeEnabled();
  },
};
