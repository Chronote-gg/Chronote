import { useState } from "react";
import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ManageMeetingAccess } from "./ManageMeetingAccess";

const mockState = jest.fn();
const mockInvalidate = jest.fn();
const mockMutate = jest.fn();

jest.mock("../../services/trpc", () => ({
  trpc: {
    useUtils: () => ({
      meetingAccess: { state: { invalidate: mockInvalidate } },
    }),
    meetingAccess: {
      state: { useQuery: (...args: unknown[]) => mockState(...args) },
      searchMembers: { useQuery: () => ({}) },
      update: {
        useMutation: () => ({ mutate: mockMutate, reset: jest.fn() }),
      },
    },
  },
}));

const availability = {
  data: { manageable: true, restricted: true, members: [], version: 3 },
  isSuccess: true,
};

function Frame() {
  const [opened, setOpened] = useState(false);
  return (
    <MantineProvider>
      <ManageMeetingAccess
        serverId="server"
        meetingId="meeting"
        opened={opened}
        onOpenedChange={setOpened}
        onSaved={() => undefined}
      />
    </MantineProvider>
  );
}

test("checks availability without members and waits for a fresh roster before editing", async () => {
  let rosterReady = false;
  mockState.mockImplementation(({ includeMembers }) => {
    if (!includeMembers) return availability;
    const members = rosterReady
      ? [{ id: "person", label: "Current member" }]
      : [];
    return {
      ...availability,
      isFetchedAfterMount: rosterReady,
      data: { ...availability.data, members },
    };
  });
  const view = render(<Frame />);
  const action = screen.getByRole("button", { name: "Manage access" });
  expect(mockState.mock.calls.every(([query]) => !query.includeMembers)).toBe(
    true,
  );

  action.focus();
  fireEvent.click(action);
  expect(mockState).toHaveBeenCalledWith(
    { serverId: "server", meetingId: "meeting", includeMembers: true },
    expect.objectContaining({ refetchOnMount: "always" }),
  );
  expect(screen.getByRole("status")).toHaveTextContent(
    "Loading meeting members",
  );
  expect(screen.queryByRole("button", { name: "Save access" })).toBeNull();

  rosterReady = true;
  view.rerender(<Frame />);
  expect(
    screen.getByRole("button", { name: "Remove Current member" }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(action).toHaveFocus());
});
