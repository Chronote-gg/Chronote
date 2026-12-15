import type { Meta, StoryObj } from "@storybook/react";
import { expect, userEvent, within } from "storybook/test";
import { Interrupted } from "../../../../apps/desktop/src/LiveTranscript";
import { Transcript } from "../../../../apps/desktop/src/Transcript";
import type { DesktopTurn } from "../../../types/desktopMeetings";
import "../../../../apps/desktop/src/styles.css";

const turns: DesktopTurn[] = [
  {
    id: "first",
    speaker: "Me",
    type: "voice",
    time: "00:05",
    offsetSeconds: 5,
    text: "Can we review the agenda first?",
  },
  {
    id: "second",
    speaker: "Speaker 1",
    type: "voice",
    time: "00:28",
    offsetSeconds: 28,
    text: "I added the equipment check.",
  },
  {
    id: "third",
    speaker: "Speaker 2",
    type: "chat",
    time: "00:39",
    offsetSeconds: 39,
    text: "I’ll take the first review.",
  },
];

const meta = {
  title: "Desktop/Transcript",
  component: Transcript,
  args: { turns },
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <main className="app-shell">
        <div className="stage">
          <Story />
        </div>
      </main>
    ),
  ],
} satisfies Meta<typeof Transcript>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SearchAndJump: Story = {
  args: {
    chapters: [
      { title: "Agenda", seconds: 5 },
      { title: "Equipment check", seconds: 28 },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.selectOptions(
      canvas.getByRole("combobox", { name: "Jump to chapter" }),
      "28",
    );
    await expect(document.activeElement).toHaveAttribute("data-turn", "second");
    await expect(
      canvas.getByRole("heading", { level: 2, name: "Equipment check" }),
    ).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: /Play chapter/ }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      canvas.getByRole("button", { name: "Search transcript" }),
    );
    const search = canvas.getByRole("textbox", { name: "Find in transcript" });
    await userEvent.type(search, "review");
    await expect(canvas.getByRole("status")).toHaveTextContent("1 of 2");
    await userEvent.keyboard("{Enter}");
    await expect(canvas.getByRole("status")).toHaveTextContent("2 of 2");
    await userEvent.keyboard("{Escape}");
    await expect(canvas.queryByRole("textbox")).not.toBeInTheDocument();
  },
};

export const FilteredConversation: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      canvas.getByRole("button", { name: "Filter transcript" }),
    );
    const dialog = within(canvas.getByRole("dialog"));
    await userEvent.click(
      dialog.getByRole("button", { name: "Chat", exact: true }),
    );
    await userEvent.click(dialog.getByRole("button", { name: "Show 1 line" }));
    await expect(canvas.queryByText(/equipment check/)).not.toBeInTheDocument();
    await expect(canvas.getByText("I’ll take the first review.")).toBeVisible();
    await userEvent.click(
      canvas.getByRole("button", { name: "Clear filters" }),
    );
    await expect(
      canvas.getByText("I added the equipment check."),
    ).toBeVisible();
  },
};

export const PartialCaption: Story = {
  args: {
    live: true,
    turns: [
      ...turns,
      {
        id: "draft",
        type: "voice",
        time: "00:56",
        offsetSeconds: 56,
        speaker: "Me",
        text: "Can we also",
        draft: true,
      },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("Can we also")).toHaveClass("interim");
    await expect(
      canvas.queryByRole("button", { name: "Copy transcript" }),
    ).not.toBeInTheDocument();
  },
};
export const ConnectionInterrupted: Story = {
  render: () => <Interrupted cause="connection" retry={() => undefined} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Check your connection",
    );
    await expect(canvas.getByRole("button", { name: "Retry" })).toBeEnabled();
    await expect(canvas.queryByText("I added the equipment check.")).toBeNull();
  },
};
export const CallUnavailable: Story = {
  render: () => <Interrupted cause="unavailable" retry={() => undefined} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "your access may have changed",
    );
    await expect(canvas.getByRole("status")).not.toHaveTextContent(
      "connection",
    );
    await expect(canvas.getByRole("button", { name: "Retry" })).toBeEnabled();
  },
};
export const RateLimited: Story = {
  render: () => <Interrupted cause="rate_limited" retry={() => undefined} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Too many requests",
    );
    await expect(canvas.getByRole("button", { name: "Retry" })).toBeEnabled();
  },
};
