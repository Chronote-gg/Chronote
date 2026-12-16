import {
  useMeetingDetailMock,
  buildMeeting,
  buildDetail,
  buildUseMeetingDetailResult,
  renderDrawer,
  mockUpdateNotes,
  mockImportNotes,
  mockRename,
  applyCorrection,
  resetDrawerFixtures,
} from "./MeetingDetailDrawer.fixture";
import { notifications } from "@mantine/notifications";
import { screen, fireEvent, waitFor } from "@testing-library/react";
describe("MeetingDetailDrawer delivery", () => {
  const writeTextMock = jest.fn().mockResolvedValue(undefined);
  beforeEach(() => resetDrawerFixtures(writeTextMock));
  it.each([
    { status: "synced", reason: null, desiredRevision: 3, syncedRevision: 3 },
    {
      status: "held",
      reason: "legacy_publication_unknown",
      desiredRevision: 0,
      syncedRevision: null,
    },
    {
      status: "unpublished",
      reason: null,
      desiredRevision: 0,
      syncedRevision: null,
    },
  ] as const)(
    "omits historical delivery metadata when opening a $status meeting",
    (state) => {
      const updateDelivery = {
        ...state,
        pollable: false as const,
        lastSuccess: null,
      };
      useMeetingDetailMock.mockReturnValue(
        buildUseMeetingDetailResult({
          detail: buildDetail({ updateDelivery }),
          meeting: buildMeeting({ updateDelivery }),
        }),
      );
      renderDrawer();
      expect(screen.getByLabelText("Copy summary as Markdown")).toBeVisible();
      expect(
        screen.queryByTestId("meeting-update-delivery"),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(/Delivery details|Publication is on hold/),
      ).not.toBeInTheDocument();
    },
  );

  it.each([
    [
      { status: "pending", reason: null, pollable: true },
      "Saved. Updating Discord.",
    ],
    [
      { status: "blocked", reason: "retry_exhausted", pollable: false },
      "Saved in Chronote. Discord didn’t update after several tries.",
    ],
    [
      { status: "held", reason: "explicit_hold", pollable: false },
      "Saved in Chronote. Discord updates are paused.",
    ],
  ] as const)("renders actual safe delivery state %s", (state, copy) => {
    const updateDelivery = {
      ...state,
      desiredRevision: 3,
      syncedRevision: null,
      lastSuccess: { at: 1767225600, contentRevision: 2 },
    };
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        detail: buildDetail({ updateDelivery }),
        meeting: buildMeeting({ updateDelivery }),
      }),
    );
    renderDrawer();
    expect(screen.getByText(copy)).toBeVisible();
    expect(screen.queryByText(/Revision 3/)).not.toBeInTheDocument();
    expect(
      screen.queryByText("Saved. Discord is up to date."),
    ).not.toBeInTheDocument();
  });

  it.each(["edit", "import"] as const)(
    "consumes the %s acknowledgment before a detail refresh",
    async (action) => {
      renderDrawer();
      fireEvent.click(screen.getByLabelText("Notes actions"));
      fireEvent.click(
        await screen.findByText(
          action === "edit" ? "Edit notes" : "Import notes",
        ),
      );
      fireEvent.click(
        await screen.findByText(
          action === "edit"
            ? "Confirm synthetic edit"
            : "Confirm synthetic import",
        ),
      );
      expect(await screen.findByText("Saved. Updating Discord.")).toBeVisible();
      expect(
        screen.queryByText("Saved. Discord is up to date."),
      ).not.toBeInTheDocument();
      expect(
        action === "edit" ? mockUpdateNotes : mockImportNotes,
      ).toHaveBeenCalledTimes(1);
    },
  );
  it("keeps a conflicting save out of saved status", async () => {
    mockUpdateNotes.mockRejectedValueOnce(
      Object.assign(new Error("Refresh and try again."), {
        data: { code: "CONFLICT" },
      }),
    );
    renderDrawer();
    fireEvent.click(screen.getByLabelText("Notes actions"));
    fireEvent.click(await screen.findByText("Edit notes"));
    fireEvent.click(await screen.findByText("Confirm synthetic edit"));
    await waitFor(() =>
      expect(notifications.show).toHaveBeenCalledWith(
        expect.objectContaining({ color: "red" }),
      ),
    );
    expect(
      screen.queryByTestId("meeting-update-delivery"),
    ).not.toBeInTheDocument();
  });
  it("consumes rename acknowledgment without inventing an ok field", async () => {
    renderDrawer();
    fireEvent.click(screen.getByLabelText("Rename meeting"));
    fireEvent.change(await screen.findByTestId("meeting-rename-input"), {
      target: { value: "Renamed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(await screen.findByText("Saved. Updating Discord.")).toBeVisible();
    expect(mockRename).toHaveBeenCalledTimes(1);
  });
  it("consumes correction acknowledgment and retains its teaching offer", async () => {
    renderDrawer();
    await applyCorrection();
    expect(await screen.findByText("Saved. Updating Discord.")).toBeVisible();
  });
});
