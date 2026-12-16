import type { Meta, StoryObj } from "@storybook/react";
import { expect, userEvent, within } from "storybook/test";
import { UpgradePreview } from "../storybook/UpgradePreview";
import type { FirstMeetingState } from "../../types/firstMeeting";

const meta = {
  title: "Pages/Join",
  tags: ["first-meeting"],
  component: UpgradePreview,
  args: { path: "/join" },
} satisfies Meta<typeof UpgradePreview>;
export default meta;
type Story = StoryObj<typeof meta>;
const meeting = {
  historyId: "story-history",
  title: "Engineering weekly planning",
  portalUrl: "https://chronote.gg/portal/meetings/example/story-history",
  discordUrl: "https://discord.com/channels/example/notes/recording",
  captureNotice: "Some audio could not be captured.",
  recoveryNotice: "Recording recovered after an interruption.",
};

export const FirstRecording: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByRole("heading", {
        name: "Record your first meeting.",
      }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("link", { name: "Open Discord" }),
    ).toHaveAttribute("href", "https://discord.com/channels/@me");
    await expect(
      canvas.getByRole("link", { name: "Open portal" }),
    ).toHaveAttribute("href", "/portal");
    await expect(canvas.getByText("Join a voice channel.")).toBeVisible();
    await expect(
      canvas.getByText("/startmeeting", { exact: true }),
    ).toBeVisible();
    await expect(canvas.getByText("End Meeting")).toBeVisible();
    await expect(canvas.queryByTestId("sample-summary")).toBeNull();
    await expect(canvas.getByText("Optional setup")).toBeVisible();
    await expect(canvas.getByText(/Keep Auto/)).toBeVisible();
  },
};
export const FirstRecordingLight: Story = {
  ...FirstRecording,
  args: { colorScheme: "light" },
};
export const SignedOut: Story = {
  ...FirstRecording,
  args: { signedIn: false },
};
export const UnknownServer: Story = {
  ...FirstRecording,
  args: { path: "/join?serverId=unavailable" },
};

function progressStory(
  state: FirstMeetingState,
  heading: string,
  action: "View recording" | "Open meeting",
): Story {
  return {
    args: { path: "/join?serverId=example", firstMeetingState: state },
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      await expect(
        await canvas.findByRole("heading", { name: heading }),
      ).toBeVisible();
      await expect(canvas.getByRole("link", { name: action })).toHaveAttribute(
        "href",
        action === "Open meeting"
          ? "https://chronote.gg/portal/meetings/example/story-history"
          : "https://discord.com/channels/example/notes/recording",
      );
      await expect(
        canvas.getByRole("link", { name: "Open portal" }),
      ).toHaveAttribute(
        "href",
        "/portal/meetings?scope=guild&serverId=example",
      );
      await expect(
        canvas.getByText("Some audio could not be captured."),
      ).toBeVisible();
      await expect(
        canvas.getByText("Recording recovered after an interruption."),
      ).toBeVisible();
      await expect(
        canvas.getByRole("button", { name: "Check again" }),
      ).toBeVisible();
      await expect(
        canvas.queryByRole("link", {
          name: action === "Open meeting" ? "View recording" : "Open meeting",
        }),
      ).not.toBeInTheDocument();
    },
  };
}
export const Recording = progressStory(
  { kind: "recording", meeting },
  "Recording in progress",
  "View recording",
);
export const Processing = progressStory(
  { kind: "processing", meeting },
  "Preparing your notes",
  "View recording",
);
export const Ready = progressStory(
  { kind: "ready", meeting },
  "Your notes are ready",
  "Open meeting",
);
export const SavedWithoutDelivery = progressStory(
  { kind: "saved", meeting },
  "Notes saved",
  "Open meeting",
);
export const DeliveryPartial = progressStory(
  { kind: "delivery_attention", delivery: "partial", meeting },
  "Notes saved. Some notes could not be posted to Discord.",
  "Open meeting",
);
export const DeliveryFailed = progressStory(
  { kind: "delivery_attention", delivery: "failed", meeting },
  "Notes saved. Discord delivery failed.",
  "Open meeting",
);
export const StatusUnavailable: Story = {
  args: { path: "/join?serverId=example", errorFor: "meetings.firstMeeting" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByText("Status unavailable. Check again to refresh it."),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Check again" }),
    ).toBeVisible();
    await expect(
      canvas.queryByRole("link", { name: "Open meeting" }),
    ).not.toBeInTheDocument();
  },
};
export const OptionalSetup: Story = {
  ...FirstRecording,
  args: { path: "/join?serverId=example" },
  play: async (context) => {
    const canvas = within(context.canvasElement);
    await expect(
      await canvas.findByText("Recent meetings you can open will appear here."),
    ).toBeVisible();
    for (const name of [
      /Spoken language/,
      /Server context/,
      /Meeting memory/,
    ]) {
      await expect(canvas.getByRole("button", { name })).toHaveAttribute(
        "aria-haspopup",
        "dialog",
      );
    }
    await expect(
      canvas.getByRole("link", { name: /Recording settings/ }),
    ).toHaveAttribute("href", "/portal/server/example/settings");
  },
};

export const SpokenLanguage: Story = {
  args: OptionalSetup.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", { name: /Spoken language/ }),
    );
    const body = within(canvasElement.ownerDocument.body);
    await expect(
      await body.findByRole("combobox", {
        name: /Language for new recordings/,
      }),
    ).toHaveValue("Auto");
    await expect(body.getByRole("button", { name: "Save" })).toBeDisabled();
  },
};
export const MeetingMemory: Story = {
  args: OptionalSetup.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", { name: /Meeting memory/ }),
    );
    const body = within(canvasElement.ownerDocument.body);
    await expect(
      await body.findByRole("button", { name: "Turn on meeting memory" }),
    ).toBeVisible();
    await expect(
      body.getByRole("button", { name: "Turn off history" }),
    ).toBeVisible();
  },
};
export const ServerContext: Story = {
  args: OptionalSetup.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", { name: /Server context/ }),
    );
    const body = within(canvasElement.ownerDocument.body);
    await expect(
      await body.findByRole("textbox", { name: /What does your group do/ }),
    ).toHaveValue("");
    await expect(body.getByRole("button", { name: "Save" })).toBeDisabled();
  },
};
export const ReadyLight: Story = {
  ...Ready,
  args: { ...Ready.args, colorScheme: "light" },
};
export const DeliveryPartialLight: Story = {
  ...DeliveryPartial,
  args: { ...DeliveryPartial.args, colorScheme: "light" },
};
export const OptionalSetupLight: Story = {
  ...OptionalSetup,
  args: { ...OptionalSetup.args, colorScheme: "light" },
};
export const FirstRecordingMobile: Story = { ...FirstRecording };
export const FirstRecordingTablet: Story = { ...FirstRecording };

export const BrowseLanguages: Story = {
  args: OptionalSetup.args,
  play: async ({ canvasElement }) => {
    await userEvent.click(
      await within(canvasElement).findByRole("button", {
        name: /Spoken language/,
      }),
    );
    const body = within(canvasElement.ownerDocument.body);
    const picker = await body.findByRole("combobox", {
      name: /Language for new recordings/,
    });
    await userEvent.click(picker);
    const option = await body.findByRole("option", { name: /Cymraeg/ });
    await expect(option.closest(".ph-no-capture.ph-mask")).not.toBeNull();
  },
};
