import { useArgs } from "storybook/preview-api";
import { expect, waitFor } from "storybook/test";
import type { Meta, StoryObj } from "@storybook/react";
import { MeetingAudioPanel } from "./MeetingAudioPanel";

const meta: Meta<typeof MeetingAudioPanel> = {
  title: "Library/MeetingAudioPanel",
  component: MeetingAudioPanel,
  args: {
    audioUrl: null,
  },
};

export default meta;

type Story = StoryObj<typeof MeetingAudioPanel>;

export const NoAudio: Story = {};

export const WithAudio: Story = {
  args: {
    audioUrl: "/audio/sample.mp3",
  },
};

export const AccessDisabled: Story = {
  args: {
    accessEnabled: false,
    audioUrl: "/audio/sample.mp3",
  },
};

export const ChaptersMobile: Story = {
  tags: ["meeting-chapters"],
  args: {
    audioUrl: "/mock-audio.wav",
    chapters: [
      { title: "Project updates", seconds: 0 },
      { title: "Equipment handoff", seconds: 1.02 },
    ],
    chaptersVisible: true,
    onChaptersVisibilityChange: () => undefined,
  },
  render: function Render(args) {
    const [, updateArgs] = useArgs();
    return (
      <MeetingAudioPanel
        {...args}
        onChaptersVisibilityChange={(chaptersVisible) =>
          updateArgs({ chaptersVisible })
        }
      />
    );
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const audio = canvasElement.querySelector("audio")!;
    const chapter = () =>
      canvas.getByRole("button", { name: /Equipment handoff/ });
    await waitFor(() => expect(chapter()).toBeEnabled());
    await userEvent.click(chapter());
    await waitFor(() => expect(audio.currentTime).toBeCloseTo(1.02));
    await expect(audio.paused).toBe(true);
    await expect(chapter()).toHaveAttribute("aria-current", "true");
    const toggle = canvas.getByRole("switch", { name: "Show chapters" });
    await userEvent.click(toggle);
    await waitFor(() =>
      expect(
        canvas.queryByRole("list", { name: "Chapters" }),
      ).not.toBeInTheDocument(),
    );
    await expect(audio.currentTime).toBeCloseTo(1.02);
    await userEvent.click(toggle);
    await expect(chapter()).toBeVisible();
  },
};

export const ChaptersDesktop: Story = {
  ...ChaptersMobile,
  tags: ["meeting-chapters"],
};
