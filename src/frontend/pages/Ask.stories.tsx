import type { Meta, StoryObj } from "@storybook/react";
import { expect, userEvent, within } from "storybook/test";
import { AskPreview } from "../storybook/AskPreview";

const meta = {
  title: "Pages/Ask starting",
  component: AskPreview,
  tags: ["ask-starting"],
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof AskPreview>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Desktop: Story = {};
export const DesktopShort: Story = {};
export const Mobile: Story = {};
export const Empty: Story = { args: { scenario: "empty" } };
export const Loading: Story = { args: { scenario: "loading" } };
export const Error: Story = { args: { scenario: "error" } };
export const NotesPending: Story = { args: { scenario: "no-notes" } };
export const SubmissionFailure: Story = { args: { submissionFails: true } };
export const AllMeetings: Story = {
  args: { allMeetings: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const scope = () => canvas.findByRole("combobox", { name: "Ask scope" });
    await expect(await scope()).toHaveValue("all");
    await userEvent.click(
      await canvas.findByRole("button", {
        name: "Product planning, Add to context",
      }),
    );
    await expect(
      await canvas.findByRole("button", { name: "Product planning, Added" }),
    ).toHaveAttribute("aria-disabled", "true");
    await userEvent.type(
      canvas.getByTestId("ask-input"),
      "What did we decide?",
    );
    await userEvent.selectOptions(await scope(), "example");
    await expect(await canvas.findByText("Shared")).toBeVisible();
    await expect(await scope()).toHaveValue("example");
    await expect(canvas.getByTestId("ask-input")).toHaveValue(
      "What did we decide?",
    );
    await expect(canvas.queryByRole("button", { name: /, Added$/ })).toBeNull();
  },
};

export const CombinedHistory: Story = {
  args: { allMeetings: true, scenario: "history" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const server = () =>
      canvas.findByRole("button", { name: /Release review/ });
    const account = () => canvas.getByRole("button", { name: /Next playtest/ });
    await expect(await server()).toBeVisible();
    const search = canvas.getByRole("textbox", { name: "Search chats" });
    await userEvent.type(search, "unmatched");
    await expect(await canvas.findByText("No matching chats.")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Clear search" }));
    await expect(search).toHaveFocus();
    await expect(search).toHaveValue("");
    await expect(canvas.getByTestId("ask-title")).toHaveTextContent("New chat");
    await userEvent.click(await server());
    await expect(await canvas.findByTestId("ask-share")).toBeVisible();
    await expect(await server()).toHaveAttribute("aria-current", "true");
    await expect(account()).not.toHaveAttribute("aria-current");
    await userEvent.click(account());
    await expect(
      await within(canvas.getByTestId("ask-pane")).findByText(
        "Friday at noon.",
      ),
    ).toBeVisible();
    await expect(canvas.queryByTestId("ask-share")).toBeNull();
  },
};

export const SelectedContext: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const add = await canvas.findAllByRole("button", {
      name: /, Add to context$/,
    });
    await userEvent.click(add[0]);
    await expect(
      await canvas.findByRole("group", { name: "Meeting context" }),
    ).toBeVisible();
    const input = canvas.getByTestId("ask-input");
    await expect(input).toHaveValue("");
    await userEvent.click(
      canvas.getByRole("button", {
        name: "Decisions",
      }),
    );
    await expect(input).toHaveValue(
      "What decisions were made in our meetings?",
    );
    await expect(canvas.queryByTestId("ask-message-user")).toBeNull();
  },
};

export const SearchContext: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", { name: "Add meeting context" }),
    );
    const dialog = await within(document.body).findByRole("dialog");
    await userEvent.type(
      within(dialog).getByRole("textbox", { name: "Find meeting context" }),
      "earlier",
    );
    await expect(
      await within(dialog).findByText("Earlier planning"),
    ).toBeVisible();
  },
};

export const RecentHistoryShort: Story = {
  args: { agentEnabled: false, searchEnabled: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("note")).toHaveTextContent(
      "Answers use up to 25 recent meetings you can access.",
    );
    await expect(
      canvas.queryByRole("button", { name: "Add meeting context" }),
    ).toBeNull();
  },
};
export const RecentHistoryMobile: Story = {
  args: { agentEnabled: false, searchEnabled: false },
  play: RecentHistoryShort.play,
};

export const HomeCheckingAccess: Story = {
  args: { home: true, scenario: "loading" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const picker = await canvas.findByRole("combobox", { name: "Ask scope" });
    await userEvent.selectOptions(picker, "example");
    await expect(
      await canvas.findByRole("option", { name: "Loading server…" }),
    ).toBeDisabled();
    await expect(
      await canvas.findByRole("status", { name: "Loading Ask" }),
    ).toBeVisible();
    await expect(canvas.queryByText(/limited to server managers/)).toBeNull();
    await expect(
      canvas.getByRole("combobox", { name: "Ask scope" }),
    ).toBeEnabled();
  },
};

async function draftFollowUp(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  const input = await canvas.findByTestId("ask-input");
  await userEvent.type(input, "Any updates?{Enter}");
  const quick = await canvas.findByRole("log", { name: "Quick chat" });
  await expect(await within(quick).findByText("Preview answer")).toBeVisible();
  await userEvent.type(canvas.getByTestId("ask-input"), "What changed?");
  return canvas;
}

export const HomeAccessRetry: Story = {
  args: { home: true, scenario: "error" },
  play: async ({ canvasElement }) => {
    const canvas = await draftFollowUp(canvasElement);
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    const retry = await canvas.findByRole("button", { name: "Try again" });
    await expect(canvas.queryByRole("log")).toBeNull();
    await userEvent.click(retry);
    await expect(await canvas.findByText("Preview answer")).toBeVisible();
    await expect(canvas.getByTestId("ask-input")).toHaveValue("What changed?");
  },
};

export const QuickChat: Story = {
  args: { home: true },
  play: async ({ canvasElement }) => {
    const canvas = await draftFollowUp(canvasElement);
    await userEvent.click(
      canvas.getByRole("link", { name: "Open full conversation" }),
    );
    await expect(await canvas.findByTestId("ask-messages")).toHaveTextContent(
      "Preview answer",
    );
    await expect(canvas.getByTestId("ask-input")).toHaveValue("What changed?");
    await expect(
      await canvas.findByTestId("ask-conversation-item"),
    ).toHaveTextContent("Preview question");
  },
};
