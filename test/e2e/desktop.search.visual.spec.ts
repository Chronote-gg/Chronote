import { expect, test, type Page } from "@playwright/test";
import {
  configureStudio,
  button,
  emit,
  nav,
  open,
  stop,
  time,
} from "../desktop/studioPage";
import { studioData } from "../desktop/studioData";

const notesField = (page: Page) =>
  page.getByRole("textbox", { name: "Find in notes" });
const matches = (page: Page) =>
  page.evaluate(() =>
    Array.from(CSS.highlights.get("notes-current") ?? [], (range) =>
      String(range),
    ),
  );

test.describe("Desktop notes search @visual", () => {
  configureStudio({ width: 1100, height: 780 });

  test("finds words across Markdown emphasis without changing the copied notes", async ({
    page,
  }) => {
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: (text: string) => {
            sessionStorage.setItem("copiedNotes", text);
            return Promise.resolve();
          },
        },
      }),
    );
    await open(page);
    await nav(page).getByText("Weekly planning").click();
    const original = await page.locator(".reading .markdown").innerHTML();
    await page.keyboard.press("Control+f");
    const find = notesField(page);
    await expect(find).toBeFocused({ timeout: 3000 });
    await find.fill("run a small trial");
    await expect.poll(() => matches(page)).toEqual(["Run a small trial"]);
    await find.fill("trial");
    await expect(page.getByText("1 of 4")).toBeVisible();
    await find.press("Shift+Enter");
    await expect(page.getByText("4 of 4")).toBeVisible();
    await find.press("Enter");
    await expect(page.getByText("1 of 4")).toBeVisible();
    await find.fill(".*");
    await expect(page.getByText("No matches")).toBeVisible();
    await find.press("Escape");
    await expect(find).toHaveCount(0);
    expect(await matches(page)).toEqual([]);
    expect(await page.locator(".reading .markdown").innerHTML()).toBe(original);
    await button(page, "Copy notes").click();
    const copied = await page.evaluate(() =>
      sessionStorage.getItem("copiedNotes"),
    );
    expect(copied).toContain("Run a **small trial on Friday**.");
    expect(copied).not.toContain("No matches");
  });

  test("task list markers reflect the saved state without a second bullet", async ({
    page,
  }) => {
    const data = studioData(Date.parse(time));
    const meeting = data.meetings.find(
      (item) => item.title === "Weekly planning",
    );
    if (!meeting) throw Error("Missing synthetic meeting");
    meeting.notes =
      "- [ ] Prepare the slides\n- [x] Check the microphone\n- Keep this ordinary bullet.";
    await open(page, { data });
    await nav(page).getByText("Weekly planning").click();
    const tasks = page.locator(".markdown li.task-list-item");
    await expect(tasks).toHaveCount(2);
    await expect(tasks.first()).toHaveCSS("list-style-type", "none");
    await expect(
      tasks.first().getByRole("checkbox", { name: "Task" }),
    ).not.toBeChecked();
    await expect(
      tasks.last().getByRole("checkbox", { name: "Task" }),
    ).toBeChecked();
    await expect(
      tasks.last().getByRole("checkbox", { name: "Task" }),
    ).toBeDisabled();
    await expect(page.locator(".markdown li").last()).toHaveCSS(
      "list-style-type",
      "disc",
    );
  });

  test("an already visible match leaves the beginning of the notes in place", async ({
    page,
  }) => {
    const data = studioData(Date.parse(time));
    const plan = data.meetings.find((m) => m.title === "Weekly planning");
    if (!plan) throw Error("Missing synthetic meeting");
    plan.summary = "Local recording check.";
    plan.notes =
      "## Decisions\n\nThe saved file was processed.\n\n## Next steps\n\n- [ ] Read the transcript.\n\n## Imported notes\n\nConfirm playback with the original file.\n\n## Reviewed\n\n- Use the shorter introduction.";
    await page.setViewportSize({ width: 1080, height: 760 });
    await open(page, { data });
    await nav(page).getByText("Weekly planning").click();
    await button(page, "Search notes").click();
    const reader = page.locator(".reading");
    const position = await reader.evaluate((el) => {
      const target = Array.from(el.querySelectorAll("li")).at(-1);
      const area = el.getBoundingClientRect();
      return {
        scroll: el.scrollTop,
        available: el.scrollHeight - el.clientHeight,
        visible: target && target.getBoundingClientRect().bottom < area.bottom,
      };
    });
    expect(position.available).toBeGreaterThan(0);
    expect(position.visible).toBe(true);
    await notesField(page).fill("shorter introduction");
    await expect.poll(() => matches(page)).toEqual(["shorter introduction"]);
    expect(await reader.evaluate((el) => el.scrollTop)).toBe(position.scroll);
  });

  test("the find shortcut follows focus in split view and clears its highlights on leaving", async ({
    page,
  }) => {
    await open(page);
    await nav(page).getByText("Weekly planning").click();
    await button(page, "Side by side").click();
    const pane = page.getByRole("region", { name: "Saved meeting notes" });
    await pane.getByText("Decisions").click();
    await page.keyboard.press("Control+f");
    await expect(notesField(page)).toBeFocused();
    await notesField(page).fill("Thursday");
    await expect.poll(() => matches(page)).toEqual(["Thursday"]);
    await page.getByText("Let’s run the trial on Friday.").click();
    await page.keyboard.press("Control+f");
    const other = page.getByRole("textbox", { name: "Find in transcript" });
    await expect(other).toBeFocused();
    await other.fill("friday");
    await expect(page.locator(".speech mark").first()).toBeVisible();
    await page.keyboard.press("Control+k");
    await page.keyboard.press("Control+f");
    await expect(
      page.getByRole("combobox", { name: "Find or paste a meeting link" }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await nav(page).getByText("My meetings").click();
    await expect(pane).toHaveCount(0);
    expect(await matches(page)).toEqual([]);
  });

  test("a short window keeps the active note match and Stop visible together", async ({
    page,
  }) => {
    await open(page);
    await button(page, "Record").click();
    await nav(page).getByText("Weekly planning").click();
    await button(page, "Search notes").click();
    await notesField(page).fill("trial");
    await page.getByLabel("Layout").selectOption("Compact");
    await page.setViewportSize({ width: 390, height: 420 });
    await notesField(page).press("Shift+Enter");
    await expect(page.getByText("4 of 4")).toBeInViewport();
    await expect(stop(page)).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const active = CSS.highlights
            .get("notes-current")
            ?.values()
            .next().value;
          const pane = document
            .querySelector(".reading")
            ?.getBoundingClientRect();
          if (!(active instanceof Range) || !pane) return false;
          const bounds = active.getBoundingClientRect();
          return bounds.top >= pane.top && bounds.bottom <= pane.bottom;
        }),
      )
      .toBe(true);
  });

  test("typing stays local and only submitting an explicit search can find an older note", async ({
    page,
  }) => {
    await open(page, { pageSize: 1 });
    await button(page, "Record").click();
    await page.keyboard.press("Control+k");
    const picker = page.getByRole("combobox", {
      name: "Find or paste a meeting link",
    });
    await picker.fill("https://example.invalid/private");
    await expect(button(page, "Search notes")).toHaveCount(0);
    await picker.fill("trial accounts");
    await expect(page.getByText(/No matches in loaded/)).toBeVisible();
    await button(page, "Search notes").click();
    const dialog = page.getByRole("dialog", { name: "Search meeting notes" });
    const query = dialog.getByRole("searchbox");
    await expect(query).toHaveValue("trial accounts");
    await expect(query).toBeFocused();
    await expect(dialog.getByText(/search provider/)).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("lastRead"))).toBe(
      "browse",
    );
    await query.press("Enter");
    await expect(dialog.getByText(/may be incomplete/)).toBeVisible();
    await expect(dialog.locator(".excerpt")).toHaveText(
      "Alex will prepare the trial accounts.",
    );
    expect(
      await page.evaluate(() =>
        Array.from(CSS.highlights.get("result-match") ?? [], String),
      ),
    ).toEqual(["trial accounts"]);
    await dialog.getByRole("button", { name: /Weekly planning/ }).click();
    await expect(notesField(page)).toHaveValue("trial accounts");
    await expect.poll(() => matches(page)).toEqual(["trial accounts"]);
    await expect(stop(page)).toBeEnabled();
    expect(await page.evaluate(() => localStorage.getItem("lastRead"))).toBe(
      "detail",
    );
    await nav(page).getByText("My meetings").click();
    await expect(page.getByText("trial accounts")).toHaveCount(0);
  });

  test("preserves search scope and only requests the next page on demand", async ({
    page,
  }) => {
    await open(page, { pageSize: 1 });
    await nav(page).getByText("My meetings").click();
    await button(page, "Search notes").click();
    const dialog = page.getByRole("dialog", { name: "Search meeting notes" });
    const field = dialog.getByRole("searchbox");
    await field.fill("next steps");
    await dialog.getByLabel("Search workspace").selectOption("personal");
    await field.press("Enter");
    await expect(dialog.getByText("Weekly planning")).toBeVisible();
    await expect(button(page, "Load more results")).toHaveCount(0);
    await dialog.getByLabel("Search workspace").selectOption("all");
    await expect(dialog.getByText("Weekly planning")).toHaveCount(0);
    await field.press("Enter");
    await expect(dialog.getByText("Weekly planning")).toBeVisible();
    await expect(dialog.getByText("Showcase rehearsal")).toHaveCount(0);
    await button(page, "Load more results").click();
    await expect(dialog.getByText("Showcase rehearsal")).toBeVisible();
    await expect(dialog.getByText("Weekly planning")).toHaveCount(1);
    await field.fill("absent term");
    await expect(dialog.getByText("Weekly planning")).toHaveCount(0);
    await field.press("Enter");
    await expect(dialog.getByText(/No matches/)).toBeVisible();
    await dialog.getByLabel("Include archived").check();
    await field.fill("First sketch");
    await field.press("Enter");
    await expect(dialog.getByText("First sketch")).toBeVisible();
    await field.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("searchbox", { name: "Search loaded meetings" }),
    ).toHaveValue("");
  });

  test("hides server search without support and keeps local filtering available", async ({
    page,
  }) => {
    await open(page, { searchDisabled: true });
    await nav(page).getByText("My meetings").click();
    await page
      .getByRole("searchbox", { name: "Search loaded meetings" })
      .fill("weekly");
    await expect(
      page.locator(".library-page").getByText("Weekly planning"),
    ).toBeVisible();
    await expect(button(page, "Search notes")).toHaveCount(0);
    await page.keyboard.press("Control+k");
    await page
      .getByRole("combobox", { name: "Find or paste a meeting link" })
      .fill("old notes");
    await expect(button(page, "Search notes")).toHaveCount(0);
  });

  test("a denied search removes loaded results and leaves a recording running", async ({
    page,
  }) => {
    await open(page, { pageSize: 1 });
    await button(page, "Record").click();
    await nav(page).getByText("My meetings").click();
    await button(page, "Search notes").click();
    const field = page.getByRole("dialog").getByRole("searchbox");
    await field.fill("next steps");
    await field.press("Enter");
    await expect(
      page.getByRole("dialog").getByText("Weekly planning"),
    ).toBeVisible();
    await emit(page, "deny-library", true);
    await button(page, "Load more results").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText("Weekly planning")).toHaveCount(0);
    await expect(stop(page)).toBeEnabled();
  });

  test("a short window can recover from an offline search and open a result", async ({
    page,
  }) => {
    await open(page);
    await page.getByLabel("Layout").selectOption("Compact");
    await page.setViewportSize({ width: 390, height: 420 });
    await page.keyboard.press("Control+k");
    const picker = page.getByRole("combobox", {
      name: "Find or paste a meeting link",
    });
    await picker.fill("trial accounts");
    await button(page, "Search notes").click();
    await emit(page, "offline", true);
    await button(page, "Search").click();
    await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
    await emit(page, "offline", false);
    await button(page, "Search").click();
    const row = page
      .getByRole("dialog")
      .getByRole("button", { name: /Weekly planning/ });
    await expect(row).toBeInViewport({ ratio: 1 });
    await row.click();
    await expect(notesField(page)).toHaveValue("trial accounts");
  });
});
