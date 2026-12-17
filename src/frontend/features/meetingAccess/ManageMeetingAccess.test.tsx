import { useState } from "react";
import { MantineProvider } from "@mantine/core";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ManageMeetingAccess } from "./ManageMeetingAccess";

const mockState = jest.fn();
const mockInvalidate = jest.fn();
const mockMutate = jest.fn();
const mockRefreshAsk = jest.fn();
const mockUpdate = jest.fn();

jest.mock("../../services/trpc", () => ({
  trpc: {
    useUtils: () => ({
      meetingAccess: { state: { invalidate: mockInvalidate } },
      ask: { invalidate: mockRefreshAsk },
    }),
    serverAccess: { roles: { useQuery: () => ({ data: [] }) } },
    meetingAccess: {
      preview: { useQuery: () => ({}) },
      state: { useQuery: (...args: unknown[]) => mockState(...args) },
      searchMembers: { useQuery: () => ({}) },
      update: {
        useMutation: (options: unknown) => {
          mockUpdate(options);
          return { mutate: mockMutate, reset: jest.fn() };
        },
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

test("fetches access only on opening and waits for a fresh roster before editing", async () => {
  let rosterReady = false;
  mockState.mockImplementation(() => {
    const members = rosterReady
      ? [{ id: "person", label: "Current member" }]
      : [];
    return {
      ...availability,
      isFetchedAfterMount: rosterReady,
      data: {
        ...availability.data,
        members,
        recorded: [],
        readers: {
          mode: "selected",
          roleIds: [],
          userIds: members.map((m) => m.id),
        },
      },
    };
  });
  const view = render(<Frame />);
  const action = screen.getByRole("button", { name: "Manage access" });
  expect(mockState).not.toHaveBeenCalled();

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

test("a successful access edit refreshes Ask including selected and recent meetings", () => {
  mockUpdate.mockClear();
  render(<Frame />);
  act(() => mockUpdate.mock.calls[0][0].onSuccess());
  expect(mockRefreshAsk).toHaveBeenCalledTimes(1);
});
