import { track } from "../../services/analytics";
jest.mock("../../services/analytics", () => ({ track: jest.fn() }));
jest.mock("../../services/trpc", () => ({
  trpc: {
    notion: {
      automationStatus: {
        useQuery: (input: { serverId: string }) => mockAutomationStatus(input),
      },
    },
  },
}));
import { render, screen, fireEvent } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import UnifiedMeetingsPage from "../UnifiedMeetingsPage";
import { meetingBrowseSearchSchema } from "../../utils/meetingBrowseSearch";
const mockNavigate = jest.fn();
const mockAutomationStatus = jest.fn();
let mockSearch = meetingBrowseSearchSchema.parse({});
import type { MeetingListItem } from "../library/types";
import type { MeetingSource } from "../../components/MeetingSources";
let mockBrowse: {
  items: MeetingListItem[];
  rows: MeetingListItem[];
  sources: MeetingSource[];
  isLoading: boolean;
  isFetching: boolean;
  error: unknown;
  hasMore: boolean;
  discoveryComplete: boolean;
  loadMore: () => void;
  refresh: () => void;
} = {
  items: [],
  rows: [],
  sources: [],
  isLoading: false,
  isFetching: false,
  error: null,
  hasMore: false,
  discoveryComplete: true,
  loadMore: jest.fn(),
  refresh: jest.fn(),
};
jest.mock("@tanstack/react-router", () => ({
  useNavigate: () => mockNavigate,
  useSearch: () => mockSearch,
}));
jest.mock("../../contexts/MeetingBrowseContext", () => ({
  useMeetingBrowseContext: () => mockBrowse,
}));
jest.mock("../../contexts/GuildContext", () => ({
  useGuildContext: () => ({
    guilds: [
      { id: "managed", name: "Managed server", canManage: true },
      { id: "member", name: "Member server", canManage: false },
    ],
  }),
}));
jest.mock("../../hooks/useInvalidateMeetingLists", () => ({
  useInvalidateMeetingLists: () => jest.fn(),
}));
jest.mock("../library/components/MeetingDetailDrawer", () => ({
  __esModule: true,
  default: ({
    selectedMeetingId,
    selectedGuildId,
    onClose,
    onFullScreenChange,
  }: {
    selectedMeetingId: string;
    selectedGuildId: string;
    onClose: () => void;
    onFullScreenChange: (value: boolean) => void;
  }) => (
    <div
      data-testid="drawer"
      data-server={selectedGuildId}
      data-meeting={selectedMeetingId}
    >
      <button onClick={onClose}>Close drawer</button>
      <button onClick={() => onFullScreenChange(true)}>Fullscreen</button>
    </div>
  ),
}));
const show = () =>
  render(
    <MantineProvider>
      <UnifiedMeetingsPage />
    </MantineProvider>,
  );
beforeEach(() => {
  mockSearch = meetingBrowseSearchSchema.parse({});
  jest.clearAllMocks();
  mockAutomationStatus.mockReturnValue({});
  mockBrowse = {
    ...mockBrowse,
    items: [],
    rows: [],
    sources: [],
    isLoading: false,
    error: null,
    hasMore: false,
    discoveryComplete: true,
  };
});
test("attendance defaults unchecked and complete All empty offers upload", () => {
  show();
  expect(
    screen.getByRole("checkbox", { name: "Only meetings I attended" }),
  ).not.toBeChecked();
  expect(
    screen.getByText("Choose a source or upload your first recording."),
  ).toBeInTheDocument();
});

function showServer(serverId: string) {
  mockSearch = meetingBrowseSearchSchema.parse({ scope: "guild", serverId });
  mockBrowse.sources = [{ id: serverId, name: "Example server" }];
  show();
}

test.each([
  {
    enabled: false,
    ownerConnected: true,
    message: "Notion exports are paused.",
  },
  {
    enabled: true,
    ownerConnected: false,
    message: "Notion exports need attention.",
  },
  {
    enabled: true,
    ownerConnected: true,
    lastError: "failed",
    message: "Notion exports need attention.",
  },
])(
  "offers managers a way to fix interrupted exports (%j)",
  ({ message, ...automation }) => {
    mockAutomationStatus.mockReturnValue({
      data: { configured: true, automation },
    });
    showServer("managed");
    expect(mockAutomationStatus).toHaveBeenCalledWith({ serverId: "managed" });
    expect(screen.getByText(message)).toBeVisible();
    const review = screen.getByRole("button", { name: "Review settings" });
    expect(review).toHaveAccessibleDescription(message);
    fireEvent.click(review);
    expect(mockNavigate).toHaveBeenCalledWith({
      to: "/portal/server/$serverId/settings",
      params: { serverId: "managed" },
    });
  },
);

test.each([undefined, { enabled: true, ownerConnected: true }])(
  "keeps the meeting list free of Notion promotions and healthy statuses (%j)",
  (automation) => {
    mockAutomationStatus.mockReturnValue({
      data: { configured: true, automation },
    });
    showServer("managed");
    expect(
      screen.queryByTestId("library-notion-status"),
    ).not.toBeInTheDocument();
  },
);

test("does not request automation status without management access", () => {
  showServer("member");
  expect(mockAutomationStatus).not.toHaveBeenCalled();
});
test.each([
  { isLoading: true },
  { discoveryComplete: false },
  { hasMore: true, discoveryComplete: false },
])(
  "does not show first-meeting guidance before discovery completes: %j",
  (state) => {
    mockBrowse = { ...mockBrowse, ...state };
    show();
    expect(
      screen.queryByText("Choose a source or upload your first recording."),
    ).not.toBeInTheDocument();
  },
);
test("personal empty offers the existing upload flow", () => {
  mockSearch = meetingBrowseSearchSchema.parse({ scope: "personal" });
  show();
  expect(
    screen.getByText("Upload your first personal recording."),
  ).toBeInTheDocument();
});
test("the current source alone does not count as a filter", () => {
  showServer("member");
  expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
});

test("filtered empty clears filters without switching the source", () => {
  mockSearch = meetingBrowseSearchSchema.parse({
    scope: "personal",
    attended: true,
  });
  show();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(mockNavigate).toHaveBeenCalledWith(
    expect.objectContaining({
      search: expect.objectContaining({ scope: "personal", attended: false }),
    }),
  );
});

function row(id: string, serverId: string): MeetingListItem {
  return {
    id,
    meetingId: id,
    serverId,
    serverName: serverId,
    channelId: id,
    channelName: "Voice",
    timestamp: "2026-01-01T00:00:00Z",
    duration: 60,
    tags: ["tag"],
    notes: "",
    audioAvailable: true,
    transcriptAvailable: true,
    title: id,
    summary: "Summary",
    dateLabel: "Jan 1",
    durationLabel: "1m",
    channelLabel: "Voice",
  };
}
test("mixed guild, owned personal and shared personal rows use the row's exact drawer pair", () => {
  mockBrowse.items = [
    row("guild-row", "guild"),
    row("owned", "personal:me"),
    row("shared", "personal:other"),
  ];
  mockBrowse.rows = mockBrowse.items;
  show();
  expect(screen.getAllByTestId("library-meeting-row")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: /^shared,/ }));
  expect(mockNavigate).toHaveBeenCalledWith(
    expect.objectContaining({
      search: expect.objectContaining({
        scope: "all",
        meetingServerId: "personal:other",
        meetingId: "shared",
      }),
    }),
  );
});
test("source selection clears source-local filters and drawer, preserving date/archive", () => {
  mockSearch = meetingBrowseSearchSchema.parse({
    attended: true,
    q: "query",
    tags: "tag",
    channelId: "channel",
    range: "7",
    archive: "all",
    meetingServerId: "guild",
    meetingId: "record",
  });
  mockBrowse.sources = [{ id: "guild", name: "Server" }];
  show();
  fireEvent.click(screen.getByRole("combobox", { name: "Meeting source" }));
  fireEvent.click(screen.getByRole("option", { name: "Personal recordings" }));
  expect(mockNavigate).toHaveBeenCalledWith({
    search: { scope: "personal", attended: false, range: "7", archive: "all" },
  });
});
test("URL history updates restore selection and closing/fullscreen preserves the list filters", () => {
  mockSearch = meetingBrowseSearchSchema.parse({
    scope: "personal",
    q: "loaded",
    range: "7",
    meetingServerId: "personal:other",
    meetingId: "record",
  });
  const view = show();
  expect(screen.getByTestId("drawer")).toHaveAttribute(
    "data-server",
    "personal:other",
  );
  fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
  expect(mockNavigate).toHaveBeenLastCalledWith({
    search: expect.objectContaining({
      q: "loaded",
      scope: "personal",
      fullScreen: true,
    }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Close drawer" }));
  expect(mockNavigate).toHaveBeenLastCalledWith({
    search: expect.objectContaining({
      q: "loaded",
      scope: "personal",
      range: "7",
    }),
  });
  expect(mockNavigate.mock.lastCall[0].search.meetingId).toBeUndefined();
  mockSearch = meetingBrowseSearchSchema.parse({
    scope: "guild",
    serverId: "next",
  });
  view.rerender(
    <MantineProvider>
      <UnifiedMeetingsPage />
    </MantineProvider>,
  );
  expect(screen.queryByTestId("drawer")).not.toBeInTheDocument();
  mockSearch = meetingBrowseSearchSchema.parse({
    scope: "personal",
    meetingServerId: "personal:other",
    meetingId: "record",
  });
  view.rerender(
    <MantineProvider>
      <UnifiedMeetingsPage />
    </MantineProvider>,
  );
  expect(screen.getByTestId("drawer")).toHaveAttribute(
    "data-meeting",
    "record",
  );
});
test("complete server empty uses server copy without granting manager setup", () => {
  mockSearch = meetingBrowseSearchSchema.parse({
    scope: "guild",
    serverId: "previous",
  });
  mockBrowse.sources = [
    { id: "previous", name: "Previous Server", retainedAccess: true },
  ];
  show();
  expect(
    screen.getByRole("heading", { name: "Get your first notes" }),
  ).toBeInTheDocument();
  expect(screen.getByTestId("first-meeting-empty-state")).toHaveTextContent(
    "Previous Server",
  );
  expect(
    screen.queryByRole("button", { name: /Spoken language/ }),
  ).not.toBeInTheDocument();
});
test("permission errors never become successful empty onboarding", () => {
  mockBrowse.error = new Error("Forbidden");
  show();
  expect(
    screen.getByText("Unable to load meetings. Try again shortly."),
  ).toBeInTheDocument();
  expect(
    screen.queryByText("Choose a source or upload your first recording."),
  ).not.toBeInTheDocument();
});
test("a missing membership source retains authorized rows without onboarding", () => {
  mockSearch = meetingBrowseSearchSchema.parse({
    scope: "guild",
    serverId: "previous",
  });
  mockBrowse.items = [row("authorized-row", "previous")];
  mockBrowse.rows = mockBrowse.items;
  show();
  expect(screen.getByText("authorized-row")).toBeInTheDocument();
  expect(
    screen.queryByTestId("first-meeting-empty-state"),
  ).not.toBeInTheDocument();
});

test("custom dates round-trip as local input values and support clearing either endpoint", () => {
  const localStart = new Date(2026, 9, 1, 9).toISOString();
  const localEnd = new Date(2026, 9, 1, 10).toISOString();
  mockSearch = meetingBrowseSearchSchema.parse({
    range: "custom",
    startDate: localStart,
    endDate: localEnd,
  });
  const view = show();
  expect(screen.getByLabelText("From")).toHaveValue("2026-10-01T09:00");
  expect(screen.getByLabelText("Until")).toHaveValue("2026-10-01T10:00");
  fireEvent.change(screen.getByLabelText("From"), {
    target: { value: "2026-10-01T09:30" },
  });
  expect(mockNavigate.mock.lastCall[0].search.startDate).toBe(
    new Date(2026, 9, 1, 9, 30).toISOString(),
  );
  mockSearch = mockNavigate.mock.lastCall[0].search;
  view.rerender(
    <MantineProvider>
      <UnifiedMeetingsPage />
    </MantineProvider>,
  );
  expect(screen.getByLabelText("From")).toHaveValue("2026-10-01T09:30");
  fireEvent.change(screen.getByLabelText("From"), { target: { value: "" } });
  expect(mockNavigate.mock.lastCall[0].search.startDate).toBeUndefined();
  mockSearch = mockNavigate.mock.lastCall[0].search;
  view.rerender(
    <MantineProvider>
      <UnifiedMeetingsPage />
    </MantineProvider>,
  );
  expect(screen.getByLabelText("From")).toHaveValue("");
  expect(
    screen.getByText("Choose both dates to load meetings in a custom range."),
  ).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Until"), { target: { value: "" } });
  expect(mockNavigate.mock.lastCall[0].search.endDate).toBeUndefined();
});
test("Last 90 days remains a selectable filter", () => {
  show();
  fireEvent.click(screen.getByTestId("library-range"));
  fireEvent.click(screen.getByRole("option", { name: "Last 90 days" }));
  expect(mockNavigate).toHaveBeenCalledWith({
    search: expect.objectContaining({ range: "90" }),
  });
});

test("the welcome marker counts one verified arrival, only counting guidance when the library settles empty", () => {
  mockSearch = meetingBrowseSearchSchema.parse({
    scope: "guild",
    serverId: "managed",
    via: "welcome",
  });
  mockBrowse.sources = [{ id: "managed", name: "Example server" }];
  mockBrowse.isLoading = true;
  const view = show();
  const rerender = () =>
    view.rerender(
      <MantineProvider>
        <UnifiedMeetingsPage />
      </MantineProvider>,
    );
  expect(track).toHaveBeenCalledTimes(1);
  expect(track).toHaveBeenCalledWith("welcome_portal_opened", {
    guild_id: "managed",
  });
  mockBrowse.isLoading = false;
  rerender();
  rerender();
  expect(track).toHaveBeenCalledTimes(2);
  expect(track).toHaveBeenLastCalledWith("onboarding_opened", {
    entry: "welcome",
    guild_id: "managed",
  });
  expect(screen.getByText("Filters and archives")).toBeVisible();
  expect(screen.getByRole("button", { name: /Spoken language/ })).toBeVisible();
  expect(
    screen.getByRole("link", { name: /Recording settings/ }),
  ).toHaveAttribute("href", "/portal/server/managed/settings");
});

test("unavailable source IDs cannot produce guild analytics or setup controls", () => {
  mockSearch = meetingBrowseSearchSchema.parse({
    scope: "guild",
    serverId: "untrusted",
    via: "welcome",
  });
  show();
  expect(track).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /Spoken language/ })).toBeNull();
});
