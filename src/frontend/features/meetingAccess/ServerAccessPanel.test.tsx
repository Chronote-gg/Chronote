import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ServerAccessForm } from "./ServerAccessPanel";
import type { ServerAccessPolicy } from "../../../services/serverAccessPolicy";
const policy: ServerAccessPolicy = {
  revision: 5,
  portal: { mode: "all" },
  attendees: true,
  channelAccess: { mode: "off" },
};
const roles = [
  { id: "role", name: "Reviewers" },
  { id: "role2", name: "Producers" },
];

function setup(saved = policy, channelCount = 0) {
  const save = jest.fn();
  render(
    <MantineProvider>
      <ServerAccessForm
        policy={saved}
        roles={roles}
        channelCount={channelCount}
        onSave={save}
        busy={false}
      />
    </MantineProvider>,
  );
  const button = screen.getByRole("button", { name: "Save server access" });
  return { save, button };
}

test("separates portal entry from the default meeting readers", async () => {
  const user = userEvent.setup();
  const { save, button } = setup();
  expect(screen.getByRole("heading", { name: "Server access" })).toBeVisible();
  expect(
    screen.getByRole("checkbox", { name: /Recorded attendees/ }),
  ).toBeChecked();
  expect(screen.queryByText("Attendees only")).toBeNull();
  expect(
    screen.getByText(/people who can’t open the earlier meeting/i),
  ).toBeVisible();
  expect(screen.getByLabelText("Who can browse the portal?")).toHaveValue(
    "all",
  );
  expect(
    screen.getByLabelText("Who can qualify through channel permissions?"),
  ).toHaveValue("off");
  expect(button).toBeDisabled();
  await user.selectOptions(
    screen.getByLabelText("Who can browse the portal?"),
    "roles",
  );
  expect(button).toBeDisabled();
  await user.click(
    screen.getByLabelText("Portal roles", { selector: "input" }),
  );
  await user.type(
    screen.getByLabelText("Portal roles", { selector: "input" }),
    "Rev",
  );
  await user.click(await screen.findByText("Reviewers"));
  await user.keyboard("{Escape}");
  expect(screen.getByText(/past and future meetings/i)).toBeVisible();
  await user.click(button);
  expect(save).toHaveBeenCalledWith({
    ...policy,
    portal: { mode: "roles", roleIds: ["role"] },
  });
});

test("explains both channel checks and preserves an explicit attendance opt-out", () => {
  const { button, save } = setup({ ...policy, attendees: false });
  expect(screen.queryByText("Custom")).toBeNull();
  expect(
    screen.getByRole("checkbox", { name: /Recorded attendees/ }),
  ).not.toBeChecked();
  fireEvent.change(
    screen.getByLabelText("Who can qualify through channel permissions?"),
    { target: { value: "all" } },
  );
  expect(screen.getByText(/View Channel and Connect/)).toBeVisible();
  expect(screen.getByText(/Read Message History/)).toBeVisible();
  fireEvent.click(button);
  expect(save).toHaveBeenCalledWith({
    ...policy,
    attendees: false,
    channelAccess: { mode: "all" },
  });
});

test("a deleted role never widens access or disappears from a saved audience", () => {
  const { button } = setup({
    ...policy,
    portal: { mode: "roles", roleIds: ["missing"] },
  });
  expect(screen.getByRole("alert")).toHaveTextContent(
    /Remove unavailable roles/,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: /Recorded attendees/ }));
  expect(button).toBeDisabled();
});

test("flags inherited voice channel exceptions even when ordinary channel access is off", () => {
  setup(policy, 2);
  expect(screen.queryByText("Custom")).toBeNull();
  expect(screen.getByText(/2 voice channels/)).toBeVisible();
});
