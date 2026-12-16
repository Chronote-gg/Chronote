import { expect, test } from "./fixtures";
import { mockFirstMeetingRequests } from "./firstMeetingMocks";
import { mockUnifiedMeetings } from "./unifiedMeetingsMocks";
import { mockGuilds } from "./mockData";

test("welcome reaches the precise server, defers settings, and saves language through the normal server API", async ({
  page,
}) => {
  const id = mockGuilds.ddm.id;
  const requests: string[] = [];
  page.on("request", (request) =>
    requests.push(new URL(request.url()).pathname),
  );
  await mockFirstMeetingRequests(page, {
    "meetings.myList": () => ({
      meetings: [],
      hasMore: false,
      discoveryComplete: true,
      nextCursor: null,
    }),
  });
  await page.goto(
    "/portal/meetings?scope=guild&serverId=" + id + "&via=welcome",
  );
  const guide = page.getByTestId("first-meeting-empty-state");
  await expect(guide).toBeVisible();
  await expect(
    guide.getByRole("link", { name: "Open Discord" }),
  ).toHaveAttribute("href", "https://discord.com/channels/" + id);
  expect(
    requests.filter((path) =>
      /servers\.channels|config\.(server|onboarding|meetingMemory|reviewMemory)|context\.get|MeetingDetailDrawer|OnboardingEditor/.test(
        path,
      ),
    ),
  ).toEqual([]);
  const language = page.getByRole("button", { name: /Spoken language/ });
  const picker = page.getByRole("combobox", {
    name: /Language for new recordings/,
  });
  const save = page.getByRole("dialog").getByRole("button", { name: "Save" });
  await language.click();
  await expect(picker).toHaveValue("Auto");
  await expect(save).toBeDisabled();
  await picker.fill("español");
  await page.getByRole("option", { name: /Spanish/ }).click();
  await expect(save).toBeEnabled();
  await save.click();
  await expect(
    guide.getByText("Spoken language saved for new meetings."),
  ).toBeVisible();
  await page.reload();
  await language.click();
  await expect(picker).toHaveValue(/Spanish/);
  await picker.fill("Auto");
  await page.getByRole("option", { name: "Auto", exact: true }).click();
  await save.click();
  await expect(
    guide.getByText("Spoken language saved for new meetings."),
  ).toBeVisible();
  expect(
    requests.some((path) =>
      /servers\.channels|config\.server|context\.get/.test(path),
    ),
  ).toBe(false);
  await guide.getByRole("link", { name: /Recording settings/ }).click();
  await expect(
    page.getByRole("heading", { name: "Server settings" }),
  ).toBeVisible();
  await expect(page).toHaveURL(
    new RegExp("/portal/server/" + id + "/settings"),
  );
});

test("manager can edit context on a phone and cancel a draft without a write", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 710 });
  const id = mockGuilds.chronote.id;
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("config.setServerOverride")) requests.push(r.url());
  });
  // Use the empty-guide state. Seed history uses "voice-a", not a Discord
  // snowflake, so it cannot be pinned by the validated /join route.
  await mockFirstMeetingRequests(page, {
    "meetings.firstMeeting": () => ({ kind: "guide" }),
  });
  await page.goto("/join?serverId=" + id);
  const context = page.getByRole("button", { name: /Server context/ });
  const input = page.getByRole("textbox", { name: "What does your group do?" });
  const dialog = page.getByRole("dialog", { name: "Server context" });
  await context.click();
  await expect(dialog).toBeVisible();
  const original = await input.inputValue();
  await input.fill("Discard this");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(requests).toHaveLength(0);
  await context.click();
  await expect(input).toHaveValue(original);
  await input.fill("  Organizing a chess league.  ");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(
    page.getByText("Server context saved for new meetings."),
  ).toBeVisible();
  expect(requests).toHaveLength(1);
  await context.click();
  await expect(input).toHaveValue("Organizing a chess league.");
  await input.fill(original);
  await dialog
    .getByRole("button", { name: original ? "Save" : "Clear context" })
    .click();
  await expect(dialog).toBeHidden();
  await context.click();
  await expect(input).toHaveValue(original);
});

test("failed reads do not display invented settings and failed writes keep the draft", async ({
  page,
}) => {
  await mockUnifiedMeetings(page, { scenario: "empty" });
  let fail = true;
  await page.route("**/trpc/config.onboarding*", async (route) => {
    if (fail) return route.abort("failed");
    return route.fulfill({
      json: [{ result: { data: { field: "context", value: "Initial" } } }],
    });
  });
  await page.route("**/trpc/config.setServerOverride*", (route) =>
    route.abort("failed"),
  );
  await page.goto(
    "/portal/meetings?scope=guild&serverId=engineering&via=welcome",
  );
  await page.getByRole("button", { name: /Server context/ }).click();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("textbox");
  await expect(dialog.getByText(/Couldn’t load/)).toBeVisible();
  await expect(input).toHaveCount(0);
  fail = false;
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(input).toHaveValue("Initial");
  await input.fill("Unsaved context");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText(/Couldn’t confirm/)).toBeVisible();
  await expect(input).toHaveValue("Unsaved context");
  await expect(dialog.locator(".ph-no-capture.ph-mask")).toHaveCount(1);
});

test("the memory control opens on demand, persists in server settings, and makes clearing explicit", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 710 });
  const id = mockGuilds.ddm.id;
  const requests: string[] = [];
  page.on("request", (r) => requests.push(new URL(r.url()).pathname));
  await mockFirstMeetingRequests(page, {
    "meetings.firstMeeting": () => ({ kind: "guide" }),
  });
  await page.goto("/join?serverId=" + id);
  const edit = page.getByRole("button", { name: /Meeting memory/ });
  await expect(edit).toBeVisible();
  expect(
    requests.some((path) =>
      /meetingMemory|reviewMemory|MeetingMemoryDialog/.test(path),
    ),
  ).toBe(false);
  await edit.click();
  const dialog = page.getByRole("dialog", { name: "Meeting memory" });
  await expect(dialog.getByText(/excerpts from recent meetings/)).toBeVisible();
  await dialog.getByRole("button", { name: "Turn on meeting memory" }).click();
  await expect(
    page.getByText("Meeting memory is on for new meetings."),
  ).toBeVisible();
  await page.goto("/portal/server/" + id + "/settings");
  await page
    .getByRole("button", { name: "Meeting memory", exact: true })
    .click();
  await expect(dialog.getByText("Meeting memory is on.")).toBeVisible();
  expect(requests.some((path) => path.includes("reviewMemory"))).toBe(false);
  await dialog.getByRole("button", { name: "Review recent topics" }).click();
  await expect(dialog.getByText("No recent topics to show.")).toBeVisible();
  expect(requests.some((path) => path.includes("reviewMemory"))).toBe(true);
  await dialog.getByRole("button", { name: "Clear memory" }).click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(requests.filter((path) => path.includes("changeMemory"))).toHaveLength(
    1,
  );
  await dialog.getByRole("button", { name: "Clear memory" }).click();
  await expect(dialog.getByText("Clear earlier topics?")).toBeVisible();
  await dialog.getByRole("button", { name: "Clear memory" }).click();
  await expect(page.getByText(/Memory cleared/)).toBeVisible();
  await page
    .getByRole("button", { name: "Meeting memory", exact: true })
    .click();
  await dialog.getByRole("button", { name: "Turn off history" }).click();
  await expect(dialog.getByText("Turn off meeting history?")).toBeVisible();
  await dialog.getByRole("button", { name: "Turn off history" }).click();
  await expect(
    page.getByText("Meeting history is off for new notes."),
  ).toBeVisible();
  await page.reload();
  await page
    .getByRole("button", { name: "Meeting memory", exact: true })
    .click();
  await expect(dialog.getByText(/Meeting history is off/)).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Review recent topics" }),
  ).toHaveCount(0);
  expect(requests.filter((path) => path.includes("changeMemory"))).toHaveLength(
    3,
  );
});

test("on a phone the open language list is visible, scrolls independently and finds native names", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await mockFirstMeetingRequests(page, {
    "meetings.firstMeeting": () => ({ kind: "guide" }),
  });
  await page.goto("/join?serverId=" + mockGuilds.chronote.id);
  await page.getByRole("button", { name: /Spoken language/ }).click();
  const field = page.getByRole("combobox", {
    name: /Language for new recordings/,
  });
  await expect(field).toHaveValue("Auto");
  await field.click();
  const options = page.getByRole("option");
  // A clipped dropdown can report all its choices as visible. Hit-test the
  // fourth row before any automatic scrolling has a chance to reveal it.
  await expect
    .poll(() =>
      options.nth(3).evaluate((row) => {
        const box = row.getBoundingClientRect();
        return row.contains(
          document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          ),
        );
      }),
    )
    .toBe(true);
  const list = page.getByRole("listbox");
  await expect(list).toHaveCount(1);
  const first = options.first();
  const before = await first.evaluate((row) => row.getBoundingClientRect().top);
  const header = page.getByRole("dialog").getByRole("heading");
  const initial = await header.evaluate(
    (node) => node.getBoundingClientRect().top,
  );
  await options.nth(2).hover();
  await page.mouse.wheel(0, 3000);
  await expect
    .poll(() => first.evaluate((row) => row.getBoundingClientRect().top))
    .toBeLessThan(before - 100);
  await expect
    .poll(() => header.evaluate((node) => node.getBoundingClientRect().top))
    .toBe(initial);
  await expect(options.last()).toBeInViewport();
  await field.fill("Cymraeg");
  await page.getByRole("option", { name: /Welsh/ }).click();
  await expect(field).toHaveValue(/Cymraeg/);
  await field.fill("العربية");
  await page.getByRole("option", { name: /Arabic/ }).click();
  await expect(field).toHaveValue(/العربية/);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("Discord shows immediate pointer feedback and a keyboard focus ring", async ({
  page,
}) => {
  await mockFirstMeetingRequests(page, {
    "meetings.firstMeeting": () => ({ kind: "guide" }),
  });
  await page.goto("/join?serverId=" + mockGuilds.chronote.id);
  const link = page.getByRole("link", { name: "Open Discord", exact: true });
  await expect(link).toBeVisible();
  await page.mouse.move(1, 1);
  const idle = await link.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );
  await link.hover();
  await expect(link).toHaveCSS("cursor", "pointer");
  await expect(link).not.toHaveCSS("background-color", idle);
  await expect(link).not.toHaveCSS("box-shadow", "none");
  const durations = await link.evaluate((el) =>
    getComputedStyle(el)
      .transitionDuration.split(",")
      .map((t) => parseFloat(t)),
  );
  expect(Math.max(...durations)).toBeLessThanOrEqual(0.16);
  await page.mouse.move(1, 1);
  await link.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(link).toBeFocused();
  await expect(link).toHaveCSS("outline-style", "solid");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await link.hover();
  await expect(link).toHaveCSS("transition-duration", "0s");
});
