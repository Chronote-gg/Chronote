import { render, screen, fireEvent } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { MeetingList } from "../MeetingList";
import { MEETING_STATUS } from "../../../../types/meetingLifecycle";
import type { MeetingListItem } from "../../../pages/library/types";

const baseItem: MeetingListItem = {
  id: "m1",
  meetingId: "meeting-1",
  channelId: "c1",
  channelName: "General",
  timestamp: "2024-01-02T00:00:00Z",
  duration: 3600,
  tags: ["tag"],
  notes: "notes",
  summarySentence: "Summary sentence",
  notesChannelId: "n1",
  notesMessageId: "msg1",
  audioAvailable: true,
  transcriptAvailable: true,
  status: MEETING_STATUS.COMPLETE,
  title: "Weekly sync",
  summary: "Summary",
  dateLabel: "Jan 2",
  recencyLabel: "2h ago",
  durationLabel: "1h",
  channelLabel: "#general",
};

describe("MeetingList", () => {
  it("calls onSelect when clicking a row", () => {
    const onSelect = jest.fn();
    render(
      <MantineProvider>
        <MeetingList
          items={[baseItem]}
          listLoading={false}
          listError={false}
          onSelect={onSelect}
          selectedMeetingId={null}
        />
      </MantineProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Weekly sync,/ }));
    expect(onSelect).toHaveBeenCalledWith("m1");
  });

  it("identifies recurring meetings by source, channel and start time", () => {
    const onSelect = jest.fn();
    render(
      <MantineProvider>
        <MeetingList
          items={[
            { ...baseItem, serverName: "Studio" },
            {
              ...baseItem,
              id: "m2",
              serverName: "Studio",
              timestamp: "2024-01-02T01:00:00Z",
            },
          ]}
          listLoading={false}
          listError={false}
          onSelect={onSelect}
          selectedMeetingId={null}
        />
      </MantineProvider>,
    );
    const actions = screen.getAllByRole("button", {
      name: /^Weekly sync, Studio, #general,/,
    });
    expect(actions).toHaveLength(2);
    expect(screen.getAllByTestId("library-meeting-row")[0]).toHaveClass(
      "ph-no-capture",
      "ph-mask",
    );
    expect(actions[0].getAttribute("aria-label")).not.toBe(
      actions[1].getAttribute("aria-label"),
    );
    fireEvent.click(actions[1]);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("m2");
  });

  it("shows empty state when no items", () => {
    render(
      <MantineProvider>
        <MeetingList
          items={[]}
          listLoading={false}
          listError={false}
          onSelect={jest.fn()}
          selectedMeetingId={null}
        />
      </MantineProvider>,
    );

    expect(
      screen.getByText("No meetings match these filters yet."),
    ).toBeInTheDocument();
  });

  it("shows archived badge when meeting is archived", () => {
    const archivedItem: MeetingListItem = {
      ...baseItem,
      id: "m2",
      meetingId: "meeting-2",
      archivedAt: "2025-12-30T12:00:00.000Z",
      title: "Archived sync",
    };
    render(
      <MantineProvider>
        <MeetingList
          items={[archivedItem]}
          listLoading={false}
          listError={false}
          onSelect={jest.fn()}
          selectedMeetingId={null}
        />
      </MantineProvider>,
    );

    expect(screen.getByText("Archived")).toBeInTheDocument();
  });

  it("shows the relative recency label when provided", () => {
    render(
      <MantineProvider>
        <MeetingList
          items={[baseItem]}
          listLoading={false}
          listError={false}
          onSelect={jest.fn()}
          selectedMeetingId={null}
        />
      </MantineProvider>,
    );

    expect(screen.getByText("2h ago")).toBeInTheDocument();
  });
});
