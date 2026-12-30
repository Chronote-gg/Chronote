import type { Meta, StoryObj } from "@storybook/react";
import { expect, within } from "storybook/test";
import { UnifiedMeetingsPreview } from "../storybook/UnifiedMeetingsPreview";
const meta = {
  title: "Meetings/Unified",
  component: UnifiedMeetingsPreview,
  tags: ["unified-meetings"],
  parameters: { layout: "fullscreen" },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await canvas.findByTestId("unified-meetings-page");
    if (args.scenario === "loading") {
      await expect(await canvas.findByTestId("library-loading")).toBeVisible();
    } else if (args.scenario === "error") {
      await expect(
        await canvas.findByText("Unable to load meetings. Try again shortly."),
      ).toBeVisible();
    } else if (args.scenario === "empty") {
      await expect(
        await canvas.findByText(
          /Upload your first personal recording|Choose a source or upload|Your first meeting in/,
        ),
      ).toBeVisible();
    } else if (args.path?.includes("q=unmatched")) {
      await expect(
        await canvas.findByText("No meetings match these filters."),
      ).toBeVisible();
    } else {
      await expect(
        (await canvas.findAllByTestId("library-meeting-row"))[0],
      ).toBeVisible();
      if (args.path?.includes("meetingId="))
        await expect(
          await within(canvasElement.ownerDocument.body).findByRole("dialog"),
        ).toHaveTextContent("Decision 1");
    }
  },
} satisfies Meta<typeof UnifiedMeetingsPreview>;
export default meta;
type Story = StoryObj<typeof meta>;
export const MixedAll: Story = {};
export const SelectedGuild: Story = {
  args: { path: "/portal/meetings?scope=guild&serverId=engineering" },
};
export const Attended: Story = {
  args: { path: "/portal/meetings?attended=true" },
};
export const Personal: Story = {
  args: { path: "/portal/meetings?scope=personal" },
};
export const AllEmpty: Story = { args: { scenario: "empty" } };
export const PersonalEmpty: Story = {
  args: { scenario: "empty", path: "/portal/meetings?scope=personal" },
};
export const ServerEmpty: Story = {
  args: {
    scenario: "empty",
    path: "/portal/meetings?scope=guild&serverId=engineering",
  },
};
export const FilteredEmpty: Story = {
  args: { path: "/portal/meetings?scope=personal&q=unmatched" },
};
export const RetainedSource: Story = {
  args: { path: "/portal/meetings?scope=guild&serverId=previous" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByText(/This source is unavailable/),
    ).toBeVisible();
    await expect(canvas.queryByTestId("library-meeting-row")).toBeNull();
  },
};
export const DeniedSource: Story = {
  args: {
    scenario: "error",
    path: "/portal/meetings?scope=guild&serverId=denied",
  },
};
export const Loading: Story = { args: { scenario: "loading" } };
export const Error: Story = { args: { scenario: "error" } };
export const Drawer: Story = {
  args: {
    path: "/portal/meetings?meetingServerId=engineering&meetingId=record-0",
  },
};
export const DrawerMobile: Story = {
  args: Drawer.args,
  play: async ({ canvasElement, userEvent }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole(
      "dialog",
    );
    const drawer = within(dialog);
    await drawer.findByText(/Decision 1:/);
    await expect(
      drawer.queryByTestId("meeting-summary-scroll"),
    ).not.toBeInTheDocument();
    const scroll = drawer.getByTestId("meeting-drawer-content");
    await expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
    await userEvent.click(drawer.getByRole("button", { name: /^Transcript$/ }));
    await expect(
      drawer.getByRole("region", { name: "Meeting transcript" }),
    ).toHaveFocus();
    await expect(scroll.scrollTop).toBeGreaterThan(0);
    scroll.scrollTop = 0;
  },
};
export const ChaptersMobile: Story = {
  tags: ["transcript-chapters"],
  args: { ...Drawer.args, scenario: "chapters" },
  play: async ({ canvasElement, userEvent }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole(
      "dialog",
    );
    const drawer = within(dialog);
    const audio = await drawer.findByRole("region", { name: "Meeting audio" });
    const chapters = within(audio).getByText("Chapters (2)");
    await expect(chapters.closest("details")).not.toHaveAttribute("open");
    await userEvent.click(chapters);
    const chapter = await drawer.findByRole("heading", {
      name: "Review handoff",
    });
    await userEvent.click(
      within(audio).getByRole("button", { name: /^Review handoff/ }),
    );
    await expect(within(chapter).getByRole("button")).toHaveFocus();
    await expect(
      drawer.getByText("We can hand off the review tomorrow."),
    ).toBeVisible();
  },
};
export const LongSources: Story = {
  args: { manySources: true, scenario: "long" },
};
export const Mobile: Story = {
  args: { manySources: true, scenario: "long" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const [first] = await canvas.findAllByTestId("library-meeting-row");
    await expect(first.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      canvasElement.ownerDocument.defaultView!.innerHeight,
    );
    await expect(
      canvas.getByRole("combobox", { name: "Meeting source" }),
    ).toHaveValue("All meetings");
  },
};
export const Tablet: Story = { args: { scenario: "long" } };
export const SourcePickerMobile: Story = {
  args: SelectedGuild.args,
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const picker = await canvas.findByRole("combobox", {
      name: "Meeting source",
    });
    await expect(picker).toHaveValue("Engineering HQ");
    await userEvent.click(picker);
    const engineering = canvas.getByRole("option", { name: "Engineering HQ" });
    await expect(within(engineering).getByText("EH")).toBeVisible();
  },
};
export const Light: Story = { args: { colorScheme: "light" } };

export const DirectLink: Story = {
  args: { path: "/portal/meetings/example/record-0", directAccess: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByText(/You can open this meeting by link/),
    ).toBeVisible();
    await expect(
      canvas.getByText("Choose the next review date."),
    ).toBeVisible();
    await expect(canvas.queryByTestId("unified-meetings-page")).toBeNull();
  },
};
export const RemovedReader: Story = {
  args: { path: "/portal/meetings/example/record-0" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByRole("heading", { name: "Meeting unavailable" }),
    ).toBeVisible();
    await expect(canvas.queryByText("Weekly review")).toBeNull();
  },
};
