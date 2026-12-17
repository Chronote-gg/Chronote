import { render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { PreviewDecision } from "./MeetingAccessPreview";
jest.mock("../../services/trpc", () => ({ trpc: {} }));

test("lists overlapping reasons and does not promise revocation on an uncertain read", () => {
  const decision = { verified: true, scope: "server" as const, missing: [] };
  const { rerender } = render(
    <MantineProvider>
      <PreviewDecision
        label="Now"
        decision={{
          ...decision,
          reasons: ["meeting_role", "attendee", "voice_channel_role"],
        }}
      />
    </MantineProvider>,
  );
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  rerender(
    <MantineProvider>
      <PreviewDecision
        label="After saving"
        decision={{ ...decision, verified: false, reasons: [] }}
      />
    </MantineProvider>,
  );
  expect(screen.queryByText("No access")).toBeNull();
  expect(screen.getByText(/Couldn’t verify/)).toBeVisible();
});
