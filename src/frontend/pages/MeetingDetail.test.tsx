import { MantineProvider } from "@mantine/core";
import { render, screen } from "@testing-library/react";
import MeetingDetail from "./MeetingDetail";
const mockLink = jest.fn();
const mockRedirect = jest.fn();
jest.mock("@tanstack/react-router", () => ({
  useParams: () => ({ serverId: "guild", meetingId: "saved" }),
  useSearch: () => ({ eventId: "focus", fullScreen: true }),
  Navigate: (props: unknown) => {
    mockRedirect(props);
    return null;
  },
}));
jest.mock("../contexts/AuthContext", () => ({
  useAuth: () => ({ protectedQueriesReady: true, logoutUrl: "/switch" }),
}));
jest.mock("../services/apiClient", () => ({
  buildApiUrl: (path: string) => "https://api.example.test" + path,
}));
jest.mock("../services/trpc", () => ({
  trpc: { meetings: { openLink: { useQuery: () => mockLink() } } },
}));
jest.mock("../features/meetingShares/PublicMeetingView", () => ({
  PublicMeetingBody: ({
    meeting,
    eventId,
  }: {
    meeting: { title: string };
    eventId: string;
  }) => (
    <div>
      {meeting.title} {eventId}
    </div>
  ),
}));
const view = () => (
  <MantineProvider>
    <MeetingDetail />
  </MantineProvider>
);
beforeEach(() => jest.clearAllMocks());

it("checks the selected meeting without opening the server, then hides a stale result after revocation", () => {
  const data = {
    accessScope: "meeting",
    meeting: { title: "Quarterly review" },
  };
  mockLink.mockReturnValue({ isFetchedAfterMount: true, data });
  const { rerender } = render(view());
  expect(
    screen.getByText(/You can open this meeting by link/),
  ).toBeInTheDocument();
  expect(screen.queryByText("Direct link only")).toBeNull();
  expect(screen.getByText("Quarterly review focus")).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: "Switch Discord account" }),
  ).toHaveAttribute("href", "/switch");
  expect(mockRedirect).not.toHaveBeenCalled();
  mockLink.mockReturnValue({
    isFetchedAfterMount: true,
    data,
    error: new Error("Access revoked"),
  });
  rerender(view());
  expect(screen.queryByText(/Quarterly/)).not.toBeInTheDocument();
  expect(screen.getByText("Meeting unavailable")).toBeInTheDocument();
});

it("waits for a fresh check before redirecting a library reader and keeps the event", () => {
  const data = { accessScope: "server" };
  mockLink.mockReturnValue({
    isFetching: true,
    isFetchedAfterMount: false,
    data,
  });
  const { rerender } = render(view());
  expect(mockRedirect).not.toHaveBeenCalled();
  mockLink.mockReturnValue({ isFetchedAfterMount: true, data });
  rerender(view());
  expect(mockRedirect).toHaveBeenCalledWith(
    expect.objectContaining({
      to: "/portal/meetings",
      replace: true,
      search: expect.objectContaining({
        meetingServerId: "guild",
        meetingId: "saved",
        eventId: "focus",
        fullScreen: true,
      }),
    }),
  );
});

it("plays a protected server recording on the authenticated API origin", () => {
  const path = "/api/meetings/guild/voice%23saved/audio";
  mockLink.mockReturnValue({
    isFetchedAfterMount: true,
    data: {
      accessScope: "meeting",
      meeting: { title: "Planning", audioAccessEnabled: true, audioUrl: path },
    },
  });
  const { container } = render(view());
  const audio = container.querySelector("audio");
  expect(audio).toHaveAttribute("src", "https://api.example.test" + path);
  expect(audio).toHaveAttribute("crossorigin", "use-credentials");
});
