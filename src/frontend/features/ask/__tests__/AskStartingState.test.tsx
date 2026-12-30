import { fireEvent, render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { AskStartingState } from "../AskStartingState";

const meeting = {
  id: "1",
  title: "Team planning",
  timestamp: "2026-11-16T14:00:00Z",
};
const props = {
  count: 4,
  notesCount: 2,
  meetings: [meeting],
  loading: false,
  failed: false,
  selectedIds: [],
  onSelect: jest.fn(),
  onExample: jest.fn(),
  onRetry: jest.fn(),
};
const show = (overrides = {}) =>
  render(
    <MantineProvider>
      <AskStartingState {...props} {...overrides} />
    </MantineProvider>,
  );
describe("Ask starting state", () => {
  test("a ready search shows meetings directly when there is no count", () => {
    show({ count: undefined, coverage: "ready" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText(meeting.title)).toBeInTheDocument();
  });

  test("distinguishes scope from note-bearing records and adds context without navigation", () => {
    show();
    expect(screen.getByRole("status")).toHaveTextContent(
      "4 accessible meetings in this view (2 with notes)",
    );
    const add = screen.getByRole("button", {
      name: "Team planning, Add to context",
    });
    expect(add).toHaveAccessibleDescription(
      new Date(meeting.timestamp).toLocaleDateString(),
    );
    fireEvent.click(screen.getByText(meeting.title));
    expect(props.onSelect).toHaveBeenCalledWith(meeting);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
  test("examples fill a question and selected cards cannot duplicate context", () => {
    const onSelect = jest.fn();
    show({ selectedIds: ["1"], onSelect });
    const added = screen.getByRole("button", { name: "Team planning, Added" });
    expect(added).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(added);
    expect(onSelect).not.toHaveBeenCalled();
    const example = "What decisions were made in our meetings?";
    fireEvent.click(screen.getByRole("button", { name: "Decisions" }));
    expect(props.onExample).toHaveBeenCalledWith(example);
  });
  test("at the three-meeting limit other meetings remain readable but cannot be added", () => {
    const onSelect = jest.fn();
    show({ selectedIds: ["2", "3", "4"], onSelect });
    const row = screen.getByRole("button", {
      name: "Team planning, Remove a meeting to add another",
    });
    row.focus();
    expect(row).toHaveFocus();
    expect(row).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(row);
    expect(onSelect).not.toHaveBeenCalled();
  });
  test("searches the library and reports partial coverage without claiming completeness", () => {
    const onSearchChange = jest.fn();
    show({ searchQuery: "planning", onSearchChange, coverage: "partial" });
    fireEvent.change(
      screen.getByRole("textbox", { name: "Find meeting context" }),
      { target: { value: "October" } },
    );
    expect(onSearchChange).toHaveBeenCalledWith("October");
    expect(screen.getByRole("note")).toHaveTextContent(
      "Some accessible meetings may be missing",
    );
  });
  test("shows a loading placeholder while looking up meetings", () => {
    show({ loading: true });
    expect(
      screen.getByRole("status", { name: "Loading meetings" }),
    ).toBeVisible();
  });
  test.each([
    [
      { count: undefined, failed: true },
      "Meeting history could not be loaded.",
    ],
    [{ count: 0, meetings: [] }, "No matching meetings are available to Ask."],
    [{ count: undefined }, "Meeting coverage is not yet confirmed."],
  ])("keeps failure, zero and unknown distinct", (overrides, text) => {
    show(overrides);
    expect(screen.getByRole("status")).toHaveTextContent(text);
    expect(screen.getByRole("status")).not.toHaveTextContent("undefined");
  });
});

test.each([{ loading: true }, { failed: true }])(
  "hides cached cards when a refresh is pending or failed (%j)",
  (state) => {
    show(state);
    expect(screen.queryByText(meeting.title)).toBeNull();
    expect(screen.queryByRole("button", { name: /Team planning/ })).toBeNull();
  },
);
