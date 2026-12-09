import { useState } from "react";
import { Drawer } from "@mantine/core";
import type { Meta, StoryObj } from "@storybook/react";
import { expect, fn, within } from "storybook/test";
import MeetingTimeline from "./MeetingTimeline";
import type {
  MeetingEvent,
  MeetingEventType,
} from "../../types/meetingTimeline";

const events: MeetingEvent[] = [
  {
    id: "event-1",
    type: "voice",
    time: "7:43",
    speaker: "Speaker A",
    text: "I think I have a good idea for a new class.",
  },
  {
    id: "event-2",
    type: "presence",
    time: "8:59",
    speaker: "Participant B",
    text: "joined the channel",
  },
  {
    id: "event-3",
    type: "chat",
    time: "9:32",
    speaker: "Participant C",
    text: "Hello, hello.",
    attachments: [
      {
        id: "att-1",
        name: "diagram.png",
        size: 48231,
        url: "https://cdn.discordapp.com/attachments/mock/diagram.png",
        contentType: "image/png",
        width: 1024,
        height: 768,
      },
      {
        id: "att-2",
        name: "notes.pdf",
        size: 173920,
        url: "https://cdn.discordapp.com/attachments/mock/notes.pdf",
        contentType: "application/pdf",
      },
    ],
  },
  {
    id: "event-4",
    type: "tts",
    time: "10:06",
    speaker: "Speaker A",
    text: "I have a good idea of what I want to do.",
  },
  {
    id: "event-5",
    type: "bot",
    time: "10:22",
    text: "Note created for this meeting.",
  },
];

const meta: Meta<typeof MeetingTimeline> = {
  title: "Components/MeetingTimeline",
  component: MeetingTimeline,
  args: {
    events,
    activeFilters: [],
    height: 320,
    inlineAttachmentPreviews: true,
    emptyLabel: "No transcript activity yet.",
  },
};

export default meta;

type Story = StoryObj<typeof MeetingTimeline>;

function FilterableTimeline(
  args: React.ComponentProps<typeof MeetingTimeline>,
) {
  const [activeFilters, setActiveFilters] = useState<MeetingEventType[]>([]);
  return (
    <MeetingTimeline
      {...args}
      activeFilters={activeFilters}
      onFiltersChange={setActiveFilters}
    />
  );
}

export const Default: Story = {
  tags: ["transcript-filters"],
  render: (args) => <FilterableTimeline {...args} />,
};

export const FiltersMobile: Story = {
  tags: ["transcript-filters"],
  render: (args) => (
    <Drawer opened onClose={fn()} size="100%" title="Sample meeting">
      <FilterableTimeline {...args} title="Transcript" />
    </Drawer>
  ),
  play: async ({ userEvent }) => {
    const body = within(document.body);
    const meeting = within(
      await body.findByRole("dialog", { name: "Sample meeting" }),
    );
    const filters = meeting.getByRole("button", { name: "Filters" });
    await expect(meeting.getByText(events[0].text)).toBeVisible();
    await userEvent.click(filters);

    const panel = await body.findByRole("dialog", {
      name: /^Filters$/,
    });
    const controls = within(panel);
    const voice = controls.getByRole("checkbox", { name: /^Voice$/ });
    const chat = controls.getByRole("checkbox", { name: /^Chat$/ });
    await expect(voice).not.toBeChecked();
    await expect(chat).not.toBeChecked();
    await userEvent.click(chat);
    await expect(chat).toBeChecked();
    await expect(meeting.getByText(events[2].text)).toBeVisible();
    await expect(meeting.queryByText(events[0].text)).not.toBeInTheDocument();
    await expect(
      meeting.getByRole("button", { name: "Filters · Chat" }),
    ).toBeVisible();

    await userEvent.click(voice);
    await expect(meeting.getByText(events[0].text)).toBeVisible();
    for (const checkbox of controls.getAllByRole("checkbox")) {
      if (!(checkbox as HTMLInputElement).checked)
        await userEvent.click(checkbox);
      await expect(checkbox).toBeChecked();
    }
    await expect(
      controls.getAllByRole("checkbox", { checked: true }),
    ).toHaveLength(5);

    await userEvent.click(controls.getByRole("button", { name: "Show all" }));
    await expect(panel).toBeVisible();
    await expect(
      controls.queryAllByRole("checkbox", { checked: true }),
    ).toHaveLength(0);
    await expect(meeting.getByText(events[0].text)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect(filters).toHaveFocus();
    await expect(
      body.getByRole("dialog", { name: "Sample meeting" }),
    ).toBeVisible();
    await userEvent.click(filters);
    await expect(
      await body.findByRole("dialog", { name: /^Filters$/ }),
    ).toBeVisible();
  },
};

export const PlaybackMobile: Story = {
  tags: ["transcript-playback"],
  args: {
    events: [
      { ...events[0], offsetSeconds: 463 },
      {
        ...events[0],
        id: "event-playing",
        time: "7:50",
        offsetSeconds: 470,
        text: "Let's check the room schedule.",
      },
      ...events.slice(1),
    ],
    onPlayFrom: fn(),
    onPause: fn(),
    playbackEventIds: ["event-playing"],
  },
  play: async ({ args, canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const buttons = canvas.getAllByRole("button", { name: /Play from here/ });
    await expect(buttons).toHaveLength(1);
    const [play] = buttons;
    await userEvent.click(canvas.getByText(events[0].text));
    await expect(args.onPlayFrom).not.toHaveBeenCalled();
    play.focus();
    await expect(
      await within(document.body).findByRole("tooltip"),
    ).toHaveTextContent("Play from here");
    await userEvent.keyboard("{Enter}");
    await expect(args.onPlayFrom).toHaveBeenCalledWith(463);
    play.blur();
    await userEvent.click(canvas.getByRole("button", { name: /^Pause,/ }));
    await expect(args.onPause).toHaveBeenCalledTimes(1);
    await expect(args.onPlayFrom).toHaveBeenCalledTimes(1);
  },
};

export const TranscriptRowsMobile: Story = {
  tags: ["transcript-rows"],
  args: {
    events: [
      { ...events[0], offsetSeconds: 463, avatarUrl: "/logo192.png" },
      {
        ...events[2],
        speaker: events[0].speaker,
        avatarUrl: "/logo192.png",
        attachments: [
          ...(events[2].attachments ?? []),
          {
            id: "expired",
            url: "https://cdn.discordapp.com/attachments/mock/old.png?ex=1",
            size: 200,
            name: "old.png",
            contentType: "image/png",
          },
        ],
      },
    ],
    onPlayFrom: fn(),
    playbackEventIds: ["event-1"],
    height: 500,
  },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("Speaker A")).toHaveLength(2);
    await expect(canvas.getByText("Chat", { exact: true })).toBeVisible();
    await expect(canvas.getByText("notes.pdf")).toBeVisible();
    await expect(
      canvas.getByText("old.png · Attachment unavailable"),
    ).toBeVisible();
  },
};

export const SharedAttachmentsMobile: Story = {
  tags: ["transcript-rows"],
  args: { events: [events[2]], inlineAttachmentPreviews: false },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("link", { name: /diagram.png/ }),
    ).toBeVisible();
    await expect(canvas.queryByRole("img")).not.toBeInTheDocument();
  },
};
