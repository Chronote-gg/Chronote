import { fireEvent, render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { MeetingAccessModal } from "./MeetingAccessModal";

const roster = [{ id: "roster", label: "Hannah Ortiz", username: "hannah" }];
const found = [{ id: "search", label: "Kiran Singh", username: "kiran" }];

function renderAccess(restricted: boolean, search = "") {
  const onSave = jest.fn();
  render(
    <MantineProvider>
      <MeetingAccessModal
        state={{ restricted, members: roster, manageable: true, version: 4 }}
        matches={found}
        search={search}
        searching={false}
        searchFailed={false}
        saving={false}
        onSearch={jest.fn()}
        onSave={onSave}
        onClose={jest.fn()}
      />
    </MantineProvider>,
  );
  return onSave;
}

test("starts from the recorded roster when limiting inherited access", () => {
  const save = renderAccess(false);
  expect(screen.getByRole("button", { name: "Save access" })).toBeDisabled();
  fireEvent.click(screen.getByRole("radio", { name: "Only selected members" }));
  expect(
    screen.getByRole("button", { name: "Remove Hannah Ortiz" }),
  ).toBeVisible();
  expect(screen.getByText(/Discord notes already posted/)).toBeVisible();
  expect(screen.getByText(/Notion export already in progress/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Save access" }));
  expect(save).toHaveBeenCalledWith(4, ["roster"]);
});

test("can replace the recorded roster with an empty allowlist", () => {
  const save = renderAccess(false);
  fireEvent.click(screen.getByRole("radio", { name: "Only selected members" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
  fireEvent.click(screen.getByRole("button", { name: "Save access" }));
  expect(save).toHaveBeenCalledWith(4, []);
});

test("adds a searched Discord member by ID and shows their handle", () => {
  const save = renderAccess(true, "kir");
  fireEvent.focus(
    screen.getByRole("combobox", { name: "Members with access" }),
  );
  expect(screen.getByText("@kiran")).toBeVisible();
  fireEvent.click(screen.getByRole("option", { name: /Kiran Singh/ }));
  fireEvent.click(screen.getByRole("button", { name: "Save access" }));
  expect(save).toHaveBeenCalledWith(4, ["roster", "search"]);
});

test("restores current server rules without restoring links", () => {
  const save = renderAccess(true);
  fireEvent.click(
    screen.getByRole("radio", { name: "Use current server rules" }),
  );
  expect(screen.getByText(/won’t repost Discord notes/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Save access" }));
  expect(save).toHaveBeenCalledWith(4, null);
});
