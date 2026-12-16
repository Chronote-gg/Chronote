import type { Meta, StoryObj } from "@storybook/react";
import { useEffect } from "react";
import { useMantineColorScheme } from "@mantine/core";
import { expect, waitFor, within } from "storybook/test";
import { FirstMeetingEmptyState } from "./FirstMeetingEmptyState";

function EmptyStatePreview({
  colorScheme = "dark",
}: {
  colorScheme?: "light" | "dark";
}) {
  const { setColorScheme } = useMantineColorScheme();
  useEffect(() => setColorScheme(colorScheme), [colorScheme, setColorScheme]);
  return (
    <div
      data-testid="empty-state-width"
      style={{ padding: 16, background: "var(--mantine-color-body)" }}
    >
      <FirstMeetingEmptyState
        discordUrl="https://discord.com/channels/12345678901234567890"
        entry="welcome"
        serverId="12345678901234567890"
        serverName="Engineering HQ"
        canManage
      />
    </div>
  );
}
const meta = {
  title: "Library/FirstMeetingEmptyState",
  tags: ["first-meeting"],
  component: EmptyStatePreview,
} satisfies Meta<typeof EmptyStatePreview>;
export default meta;
type Story = StoryObj<typeof meta>;

export const FirstNotes: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("heading", { name: "Get your first notes" }),
    ).toBeVisible();
    await expect(canvas.getByText(/Keep Auto/)).toBeVisible();
    const open = canvas.getByRole("link", { name: "Open Discord" });
    await expect(open).toHaveAttribute(
      "href",
      "https://discord.com/channels/12345678901234567890",
    );
    const root = canvas.getByTestId("first-meeting-empty-state");
    const wrapper = canvas.getByTestId("empty-state-width");
    const setup = canvas.getByRole("complementary", { name: "Optional setup" });
    await expect(
      root.querySelector("ol")!.compareDocumentPosition(setup) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const style = getComputedStyle(root);
    const insets =
      parseFloat(style.paddingLeft) +
      parseFloat(style.paddingRight) +
      parseFloat(style.borderLeftWidth) +
      parseFloat(style.borderRightWidth);
    for (const width of [599, 601, 799, 801]) {
      root.style.width = `${width + insets}px`;
      await waitFor(() => {
        const steps = root.querySelector("ol")!;
        const a = steps.children[0].getBoundingClientRect();
        const b = steps.children[1].getBoundingClientRect();
        const instruction = open.getBoundingClientRect();
        const side = setup.getBoundingClientRect();
        expect(
          Math.round(
            root.clientWidth -
              parseFloat(style.paddingLeft) -
              parseFloat(style.paddingRight),
          ),
        ).toBe(width);
        if (width < 750) expect(side.top).toBeGreaterThan(instruction.bottom);
        else expect(side.left).toBeGreaterThan(instruction.right);
        expect(b.top).toBeGreaterThan(a.top);
        expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth);
      });
    }
    root.style.width = "";
    await expect(wrapper.scrollWidth).toBeLessThanOrEqual(wrapper.clientWidth);
    await expect(
      canvas.getByRole("button", { name: /Spoken language/ }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: /Server context/ }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("link", { name: /Recording settings/ }),
    ).toHaveAttribute("href", "/portal/server/12345678901234567890/settings");
  },
};
export const FirstNotesLight: Story = {
  ...FirstNotes,
  args: { colorScheme: "light" },
};
export const FirstNotesMobile: Story = { ...FirstNotes };
export const FirstNotesTablet: Story = { ...FirstNotes };
export const FirstNotesLightMobile: Story = {
  ...FirstNotes,
  args: { colorScheme: "light" },
};
export const FirstNotesLightTablet: Story = {
  ...FirstNotes,
  args: { colorScheme: "light" },
};
