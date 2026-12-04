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
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const audio = canvasElement.querySelector("audio")!;
    // CI's static HTTP server does not support media range requests.
    const audioFile = await (await fetch(audio.currentSrc || audio.src)).blob();
    const audioUrl = URL.createObjectURL(audioFile);
    audio.src = audioUrl;
    try {
      const chapter = () =>
        canvas.getByRole("button", { name: /Equipment handoff/ });
      await waitFor(() => expect(audio.readyState).toBeGreaterThan(0));
      await userEvent.click(chapter());
      await waitFor(() => expect(audio.currentTime).toBeCloseTo(1.02));
      await expect(audio.paused).toBe(true);
      await expect(chapter()).toHaveAttribute("aria-current", "true");
      await expect(canvas.queryByRole("switch")).not.toBeInTheDocument();
    } finally {
      URL.revokeObjectURL(audioUrl);
    }
  },
};

export const ChaptersDesktop: Story = {
  ...ChaptersMobile,
  tags: ["meeting-chapters"],
};
