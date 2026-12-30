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

const finalChapterTitle =
  "Equipment handoff and planning for the next round of changes, including outstanding tasks, review deadlines, and the final decisions";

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
      { title: finalChapterTitle, seconds: 1.02 },
      { title: "Outside recording", seconds: 9999 },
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
      await waitFor(() =>
        expect(canvas.queryByText("Outside recording")).not.toBeInTheDocument(),
      );
      const summary = canvas.getByText("Chapters (2)");
      await expect(summary.closest("details")).not.toHaveAttribute("open");
      await userEvent.click(summary);
      await expect(chapter()).toBeVisible();
      await expect(chapter()).toHaveAccessibleDescription(
        "Seek to chapter in audio",
      );
      await userEvent.click(chapter());
      await waitFor(() => expect(audio.currentTime).toBeCloseTo(1.02));
      await expect(audio.paused).toBe(true);
      await expect(chapter()).toHaveAttribute("aria-current", "true");
      const label = canvas.getByText(finalChapterTitle);
      const range = document.createRange();
      range.selectNodeContents(label);
      const bounds = label.getBoundingClientRect();
      const lines = Array.from(range.getClientRects());
      for (const line of lines) {
        await expect(line.top).toBeGreaterThanOrEqual(bounds.top - 1);
        await expect(line.bottom).toBeLessThanOrEqual(bounds.bottom + 1);
        await expect(line.right).toBeLessThanOrEqual(bounds.right + 1);
      }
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
