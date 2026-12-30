import {
  useMeetingDetailMock,
  buildMeeting,
  buildDetail,
  buildUseMeetingDetailResult,
  renderDrawer,
  drawerForSelection,
  mockUpdateNotes,
  mockImportNotes,
  mockRename,
  applyCorrection,
  resetDrawerFixtures,
} from "./MeetingDetailDrawer.fixture";
import { notifications } from "@mantine/notifications";
import { screen, fireEvent, waitFor } from "@testing-library/react";
import type { MeetingUpdatePublicDelivery } from "../../../../services/meetingUpdateStatus";
import type { MeetingStatus } from "../../../../types/meetingLifecycle";

function mockDelivery(
  updateDelivery: MeetingUpdatePublicDelivery,
  status: MeetingStatus = "complete",
) {
  useMeetingDetailMock.mockReturnValue(
    buildUseMeetingDetailResult({
      detail: buildDetail({ updateDelivery, status }),
      meeting: buildMeeting({ updateDelivery, status }),
    }),
  );
}

function mockSettledDelivery(
  status: "synced" | "unpublished",
  desiredRevision: number,
) {
  mockDelivery({
    status,
    reason: null,
    pollable: false,
    desiredRevision,
    syncedRevision: status === "synced" ? desiredRevision : null,
    lastSuccess: null,
  });
}

describe("MeetingDetailDrawer delivery", () => {
  const writeTextMock = jest.fn().mockResolvedValue(undefined);
  beforeEach(() => resetDrawerFixtures(writeTextMock));
  it.each([
    [
      { status: "pending", reason: null, pollable: true },
      "Saved. Updating Discord.",
    ],

    [
      { status: "blocked", reason: "retry_exhausted", pollable: false },
      "Saved. Discord update needs attention.",
    ],
    [
      { status: "held", reason: "explicit_hold", pollable: false },
      "Saved in Chronote only.",
    ],
  ] as const)("renders actual safe delivery state %s", (state, copy) => {
    mockDelivery({
      ...state,
      desiredRevision: 3,
      syncedRevision: null,
      lastSuccess: { at: 1767225600, contentRevision: 2 },
    });
    renderDrawer();
    expect(screen.getByText(copy)).toBeVisible();
    expect(screen.queryByText(/Revision 3/)).not.toBeInTheDocument();
    expect(
      screen.queryByText("Saved. Discord is up to date."),
    ).not.toBeInTheDocument();
  });

  it.each(["synced", "unpublished"] as const)(
    "omits stale %s confirmations when reopening a meeting",
    (status) => {
      mockSettledDelivery(status, 3);
      renderDrawer();
      expect(
        screen.queryByTestId("meeting-update-delivery"),
      ).not.toBeInTheDocument();
    },
  );

  it.each([
    ["blocked", "missing_target", "The original Discord post is missing."],
    [
      "uncertain",
      "provider_outcome_unknown",
      "Check the Discord post before sending another update.",
    ],
    [
      "held",
      "initial_publication_unsettled",
      "Chronote couldn’t confirm the first Discord post.",
    ],
    [
      "held",
      "repair_publication_unsettled",
      "Chronote is checking the Discord post.",
    ],
    [
      "held",
      "access_changed",
      "Meeting access settings prevent Discord updates.",
    ],
  ] as const)(
    "explains a %s initial post (%s) without claiming an edit",
    (status, reason, explanation) => {
      mockDelivery({
        status,
        reason,
        pollable: false,
        desiredRevision: 0,
        syncedRevision: null,
        lastSuccess: null,
      });
      renderDrawer();
      expect(screen.getByTestId("meeting-update-delivery").textContent).toBe(
        explanation,
      );
    },
  );

  it.each(["starting", "in_progress", "processing"] as const)(
    "does not flag normal %s work as an unconfirmed post",
    (status) => {
      mockDelivery(
        {
          status: "held",
          reason: "initial_publication_unsettled",
          pollable: false,
          desiredRevision: 0,
          syncedRevision: null,
          lastSuccess: null,
        },
        status,
      );
      renderDrawer();
      expect(
        screen.queryByTestId("meeting-update-delivery"),
      ).not.toBeInTheDocument();
    },
  );

  it("does not treat missing historical delivery records as failed posts", () => {
    const delivery = {
      status: "held",
      reason: "legacy_publication_unknown",
      pollable: false,
      syncedRevision: null,
      lastSuccess: null,
    } as const;
    mockDelivery({ ...delivery, desiredRevision: 0 });
    const view = renderDrawer();
    expect(
      screen.queryByTestId("meeting-update-delivery"),
    ).not.toBeInTheDocument();
    mockDelivery({ ...delivery, desiredRevision: 1 });
    view.rerender(drawerForSelection("m1"));
    expect(screen.getByTestId("meeting-update-delivery")).toHaveTextContent(
      "Chronote couldn’t verify the original Discord post.",
    );
  });

  it.each(["synced", "unpublished"] as const)(
    "keeps the %s confirmation when a newer revision overtakes a pending save",
    async (status) => {
      const view = renderDrawer();
      await applyCorrection();
      expect(await screen.findByText("Saved. Updating Discord.")).toBeVisible();
      mockSettledDelivery(status, 4);
      view.rerender(drawerForSelection("m1"));
      expect(screen.getByTestId("meeting-update-delivery").textContent).toBe(
        status === "synced" ? "Saved. Discord is up to date." : "Saved.",
      );
    },
  );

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
