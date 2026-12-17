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
        input={{ serverId: "server", meetingId: "voice#time" }}
        roles={[{ id: "role", name: "Reviewers" }]}
        state={{
          restricted,
          recorded: roster,
          members: restricted ? roster : [],
          readers: {
            mode: restricted ? "selected" : "inherit",
            roleIds: [],
            userIds: restricted ? ["roster"] : [],
          },
          manageable: true,
          version: 4,
          serverRules: {
            policy: {
              revision: 1,
              attendees: true,
              portal: { mode: "roles", roleIds: ["role"] },
              channelAccess: { mode: "off" },
            },
            channel: { revision: 0, roleIds: [] },
            requiresNotesChannelAccess: true,
          },
        }}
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

test("shows inherited readers with an empty list", () => {
  const save = renderAccess(false);
  expect(
    screen.getByText(
      /server owner and Discord Administrators can always open/i,
    ),
  ).toBeVisible();
  expect(
    screen.getByText(/including meeting chat participants/i),
  ).toBeVisible();
  expect(
    screen.getByText(
      /later summaries and live voice replies can repeat details/i,
    ),
  ).toBeVisible();
  expect(screen.queryByText(/include yourself/i)).toBeNull();
  expect(
    screen.getByRole("link", { name: "Change server defaults" }),
  ).toHaveAttribute("href", "/portal/server/server/settings#server-access");
  expect(screen.getByRole("button", { name: "Save access" })).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
});

test("limiting inherited access never preselects the recorded roster", () => {
  const save = renderAccess(false);
  fireEvent.click(
    screen.getByRole("radio", { name: "Limit to selected people and roles" }),
  );
  expect(
    screen.queryByRole("button", { name: "Remove Hannah Ortiz" }),
  ).toBeNull();
  expect(screen.getByText(/Only the owner and Administrators/)).toBeVisible();
  expect(
    screen.getByText(
      /Limiting readers keeps these notes out of later summaries/i,
    ),
  ).toBeVisible();
  expect(screen.getByText(/Discord notes already posted/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Save access" }));
  expect(save).toHaveBeenCalledWith(4, {
    mode: "selected",
    userIds: [],
    roleIds: [],
  });
});

test("reviews direct-link exceptions before saving", () => {
  const save = renderAccess(false);
  fireEvent.focus(screen.getByRole("combobox", { name: "Selected roles" }));
  fireEvent.click(screen.getByRole("option", { name: "Reviewers" }));
  expect(screen.getByText(/Direct link only/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Save access" }));
  expect(save).toHaveBeenCalledWith(4, {
    mode: "inherit",
    userIds: [],
    roleIds: ["role"],
  });
});

test("adds a searched Discord member by ID and shows their handle", () => {
  const save = renderAccess(true, "kir");
  fireEvent.focus(screen.getByRole("combobox", { name: "Selected people" }));
  expect(screen.getByText("@kiran")).toBeVisible();
  fireEvent.click(screen.getByRole("option", { name: /Kiran Singh/ }));
  fireEvent.click(screen.getByRole("button", { name: "Save access" }));
  expect(save).toHaveBeenCalledWith(4, {
    mode: "selected",
    userIds: ["roster", "search"],
    roleIds: [],
  });
});

test("restores current server rules without restoring links", () => {
  const save = renderAccess(true);
  fireEvent.click(screen.getByRole("radio", { name: "Add readers" }));
  expect(screen.getByText(/won’t repost Discord notes/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Save access" }));
  expect(save).toHaveBeenCalledWith(4, {
    mode: "inherit",
    userIds: ["roster"],
    roleIds: [],
  });
});
