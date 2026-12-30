import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { guildState, resetFrontendMocks } from "./testUtils";
import { setAskConversationQuery, setAskSettingsQuery } from "./mocks/trpc";
import { AskDraftProvider } from "../../src/frontend/features/ask/AskDraft";
import { PortalQuestion } from "../../src/frontend/features/home/PortalQuestion";

function HomeQuestion() {
  return (
    <AskDraftProvider>
      <PortalQuestion />
    </AskDraftProvider>
  );
}

test("Home waits for the selected server even when Ask settings are ready", () => {
  resetFrontendMocks();
  setAskConversationQuery({ data: null });
  const server = { id: "example", name: "Example", canManage: false };
  guildState.guilds = [server];
  const { rerender } = render(<HomeQuestion />, { wrapper: MantineProvider });
  const scope = () => screen.getByRole("combobox", { name: "Ask scope" });
  const question = () => screen.getByTestId("ask-input");
  fireEvent.change(question(), { target: { value: "Which day?" } });
  fireEvent.change(scope(), { target: { value: server.id } });
  expect(scope()).toHaveValue(server.id);

  guildState.loading = true;
  guildState.guilds = [];
  rerender(<HomeQuestion />);
  expect(screen.queryByText(/limited to server managers/)).toBeNull();
  expect(screen.queryAllByText("Unavailable server")).toHaveLength(0);
  expect(screen.getByRole("status", { name: "Loading Ask" })).toBeVisible();
  expect(screen.queryByTestId("ask-input")).toBeNull();
  expect(scope()).toHaveValue(server.id);

  guildState.guilds = [server];
  guildState.loading = false;
  rerender(<HomeQuestion />);
  expect(question()).toHaveValue("Which day?");
  expect(question()).toBeEnabled();

  setAskSettingsQuery({
    data: { askMembersEnabled: false, askSharingPolicy: "off" },
  });
  rerender(<HomeQuestion />);
  expect(screen.getByRole("status")).toHaveTextContent(
    "Ask is limited to server managers.",
  );
  expect(screen.queryByTestId("ask-input")).toBeNull();
});
