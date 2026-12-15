import { expect, test, type Page } from "@playwright/test";
import {
  configureStudio,
  open,
  button,
  nav,
  heading,
  emit,
  list,
  time,
} from "../desktop/studioPage";
import { studioData, type Scenario } from "../desktop/studioData";

const dialog = (page: Page) => page.getByRole("dialog");
const inside = (page: Page, name: string) =>
  dialog(page).getByRole("button", { name, exact: true });
const writes = (page: Page) =>
  page.evaluate(() => localStorage.getItem("edits"));
async function manage(page: Page, options: Partial<Scenario> = {}) {
  await open(page, { editAllowed: true, ...options });
  await nav(page)
    .getByRole("button", { name: /Weekly planning/ })
    .click();
  await button(page, "Manage meeting").click();
}
test.describe("Desktop personal edits @visual", () => {
  configureStudio({ width: 1060, height: 740 }, "UTC");

  test("personal changes need their own consent and the library reflects a confirmed rename", async ({
    page,
  }) => {
    await manage(page, { editAllowed: false, allowAudio: true });
    await expect(dialog(page)).toContainText("Notion");
    await expect(inside(page, "Rename meeting")).toHaveCount(0);
    await expect(inside(page, "Edit tags")).toHaveCount(0);
    await inside(page, "Allow changes").click();
    await inside(page, "Rename meeting").click();
    expect(await page.evaluate(() => localStorage.getItem("approval"))).toBe(
      "edit",
    );
    const field = page.getByLabel("Meeting name");
    await field.fill("Name with too many words in it");
    await expect(inside(page, "Rename")).toBeDisabled();
    await field.fill("Annual  planning");
    await inside(page, "Rename").click();
    await expect(heading(page, "Annual planning")).toBeVisible();
    await expect(
      nav(page).getByRole("button", { name: /Annual planning/ }),
    ).toBeVisible();
    await button(page, "Listen").click();
    await expect(button(page, "Pause playback")).toBeVisible();
    await button(page, "Close player").click();
    await nav(page).getByRole("button", { name: "My meetings" }).click();
    await expect(list(page).getByText("Annual planning")).toBeVisible();
    expect(await writes(page)).toBe("1");
  });

  test("personal tags update the meeting and leave a filter that requires both tags", async ({
    page,
  }) => {
    await open(page, { editAllowed: true });
    await nav(page).getByRole("button", { name: "My meetings" }).click();
    await button(page, "Filters").click();
    const tagFilter = page.getByLabel("Tags", { exact: true });
    await tagFilter.fill(
      Array.from({ length: 21 }, (_, index) => "tag" + index).join(", "),
    );
    await expect(button(page, "Apply tags")).toBeDisabled();
    await expect(page.getByRole("alert")).toContainText("20 tags");
    await tagFilter.fill("planning, DESIGN");
    await button(page, "Apply tags").click();
    await expect(list(page).getByText("Design critique")).toHaveCount(0);
    await list(page).getByText("Weekly planning").click();
    await button(page, "Manage meeting").click();
    await inside(page, "Edit tags").click();
    const tags = dialog(page).getByLabel("Tags", { exact: true });
    await expect(tags).toHaveValue("Planning, Design");
    await tags.fill(" Planning , Design, Planning, ");
    await expect(inside(page, "Save tags")).toBeDisabled();
    await tags.fill("Design, " + "x".repeat(51));
    await expect(inside(page, "Save tags")).toBeDisabled();
    await expect(dialog(page).getByRole("alert")).toContainText("50");
    await tags.fill("Planning, Design");
    await inside(page, "Remove Planning").click();
    await expect(tags).toBeFocused();
    await expect(tags).toHaveValue("Design");
    await tags.fill("Design, Friday, Friday");
    await inside(page, "Save tags").click();
    const metadata = page.locator(".metadata");
    await expect(metadata.getByText("Friday")).toHaveCount(1);
    await expect(metadata.getByText("Planning")).toHaveCount(0);
    await expect(heading(page, "Decisions")).toBeVisible();
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(tagFilter).toHaveValue("planning, DESIGN");
    await expect(
      heading(page, "No meetings match these filters"),
    ).toBeVisible();
    await expect(page.getByText(/must have every tag/)).toBeVisible();
    await expect(list(page).getByText("Weekly planning")).toHaveCount(0);
    await tagFilter.fill("Friday");
    await button(page, "Apply tags").click();
    await list(page).getByText("Weekly planning").click();
    await page.setViewportSize({ width: 390, height: 420 });
    await button(page, "Manage meeting").click();
    await inside(page, "Edit tags").click();
    await expect(tags).toHaveValue("Design, Friday");
    await tags.clear();
    await expect(dialog(page)).toContainText("remove all tags");
    await expect(inside(page, "Save tags")).toBeInViewport({ ratio: 1 });
    await inside(page, "Save tags").click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(metadata.locator(".tag")).toHaveCount(0);
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(list(page).getByText("Weekly planning")).toHaveCount(0);
    expect(await writes(page)).toBe("2");
  });

  test("a lost tag receipt refreshes the filter without saving twice", async ({
    page,
  }) => {
    await open(page, { editAllowed: true, dropEditReceipt: true });
    await nav(page).getByRole("button", { name: "My meetings" }).click();
    await button(page, "Filters").click();
    await page.getByLabel("Tags", { exact: true }).fill("Planning");
    await button(page, "Apply tags").click();
    await list(page).getByText("Weekly planning").click();
    await button(page, "Manage meeting").click();
    await inside(page, "Edit tags").click();
    await dialog(page).getByLabel("Tags", { exact: true }).fill("Workshops");
    await inside(page, "Save tags").click();
    await expect(dialog(page).getByRole("alert")).toContainText(
      "Couldn’t confirm",
    );
    await expect(inside(page, "Copy draft")).toBeVisible();
    await expect(inside(page, "Save tags")).toHaveCount(0);
    await inside(page, "Refresh meeting").click();
    await inside(page, "Discard changes").click();
    await expect(
      page.locator(".metadata").getByText("Workshops"),
    ).toBeVisible();
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(list(page).getByText("Weekly planning")).toHaveCount(0);
    expect(await writes(page)).toBe("1");
  });

  test("editing notes previews Markdown safely, checks the size in bytes and keeps a draft after Escape", async ({
    page,
  }) => {
    await manage(page);
    await inside(page, "Edit notes").click();
    const field = page.getByLabel("Meeting notes", { exact: true });
    await field.fill("中".repeat(10001));
    await expect(inside(page, "Save notes")).toBeDisabled();
    await expect(dialog(page)).toContainText("30 KB");
    const draft =
      "## Workshop decisions\n\n- Approved the **new layout**.\n\n![example](https://private.invalid/image.png)";
    await field.fill(draft);
    await inside(page, "Preview").click();
    await expect(
      dialog(page).getByRole("heading", { name: "Workshop decisions" }),
    ).toBeVisible();
    await expect(dialog(page).locator("img")).toHaveCount(0);
    const preview = dialog(page).getByRole("region", { name: "Preview notes" });
    await expect(preview).toHaveAttribute("tabindex", "0");
    await preview.focus();
    await expect(preview).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toContainText("Discard changes?");
    await inside(page, "Keep editing").click();
    await expect(field).toHaveValue(draft);
    await inside(page, "Save notes").click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(heading(page, "Workshop decisions")).toBeVisible();
    await button(page, "Refresh meeting").click();
    await expect(page.locator(".reading strong")).toHaveText("new layout");
    expect(await writes(page)).toBe("1");
  });

  test("a local notes file stays in the draft until the owner confirms an append with its source", async ({
    page,
  }) => {
    await manage(page);
    await inside(page, "Append notes").click();
    const field = page.getByLabel("Additional notes", { exact: true });
    await field.fill("Keep this paragraph.");
    const upload = page.locator('input[type="file"]');
    const fixture = {
      name: "draft.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("## Workshop\r\n\r\nShared **decision**."),
    };
    const fileDialog = page.waitForEvent("filechooser");
    await inside(page, "Open file").click();
    await (await fileDialog).setFiles(fixture);
    const review = page.getByRole("dialog", { name: "Review notes file" });
    await expect(review.getByText("draft.md")).toBeVisible();
    await expect(
      review.getByRole("heading", { name: "Workshop" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(review).toHaveCount(0);
    await expect(field).toHaveValue("Keep this paragraph.");
    await upload.setInputFiles(fixture);
    await review.getByRole("button", { name: "Add below draft" }).click();
    await expect(field).toHaveValue(
      "Keep this paragraph.\n\n## Workshop\n\nShared **decision**.",
    );
    await page.setViewportSize({ width: 390, height: 420 });
    await page.getByText("Source (optional)").click();
    await page.getByLabel("Source name").fill("Workshop log");
    const url = page.getByLabel("Source URL");
    await url.fill("file:///private.txt");
    await expect(inside(page, "Append notes")).toBeDisabled();
    await expect(dialog(page)).toContainText("http:// or https://");
    await expect(dialog(page).getByRole("alert")).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 980, height: 740 });
    await url.fill("https://example.org/minutes");
    await inside(page, "Preview").click();
    await expect(dialog(page)).toContainText(
      "Source: Workshop log - https://example.org/minutes",
    );
    await expect(dialog(page).locator("a")).toHaveCount(0);
    expect(await writes(page)).toBeNull();
    await inside(page, "Append notes").click();
    await expect(page.locator(".reading")).toContainText(
      "Keep this paragraph.",
    );
    await expect(page.locator(".reading")).toContainText("Workshop log");
    await expect(page.locator(".reading")).not.toContainText("draft.md");
    expect(await writes(page)).toBe("1");
  });

  test("append preview starts at the new section even after an earlier import", async ({
    page,
  }) => {
    const data = studioData(Date.parse(time));
    const weekly = data.meetings.find(
      (meeting) => meeting.title === "Weekly planning",
    );
    if (!weekly) throw Error("Missing weekly meeting");
    weekly.notes =
      "## Imported notes\r\n\r\nOlder text.\r\n\r\n" +
      "A previous agenda item.\r\n\r\n".repeat(34);
    await manage(page, { data });
    await inside(page, "Append notes").click();
    const draft = page.getByLabel("Additional notes", { exact: true });
    const addition =
      "Confirm the new schedule.\n\n" +
      "Another line.\n\n".repeat(25) +
      "## Imported notes\n\nAn embedded section.";
    await draft.fill(addition);
    await inside(page, "Preview").click();
    const region = dialog(page).getByRole("region", { name: "Preview notes" });
    const headers = region.getByRole("heading", { name: "Imported notes" });
    await expect(headers).toHaveCount(3);
    await expect(headers.nth(1)).toBeInViewport({ ratio: 1 });
    await expect(region.getByText("Confirm the new schedule.")).toBeInViewport({
      ratio: 1,
    });
    await region.focus();
    await page.keyboard.press("Home");
    await expect(headers.first()).toBeInViewport({ ratio: 1 });
    await inside(page, "Write").click();
    await expect(draft).toHaveValue(addition);
    expect(await writes(page)).toBeNull();
  });

  test("invalid note files cannot overwrite a draft or save the meeting", async ({
    page,
  }) => {
    await manage(page);
    await inside(page, "Edit notes").click();
    const field = page.getByLabel("Meeting notes", { exact: true });
    await field.fill("Draft to keep");
    const upload = page.locator('input[type="file"]');
    const invalidFiles: Array<[string, Buffer, RegExp]> = [
      ["notes.docx", Buffer.from("sample"), /Markdown or text/],
      ["large.txt", Buffer.from("中".repeat(10001)), /30 KB/],
      ["broken.md", Buffer.from([255, 254, 0]), /UTF-8/],
      ["blank.txt", Buffer.from("   "), /empty/],
    ];
    for (const [name, buffer, message] of invalidFiles) {
      await upload.setInputFiles({ name, mimeType: "text/plain", buffer });
      const review = page.getByRole("dialog", { name: "Review notes file" });
      await expect(review.getByRole("alert")).toHaveText(message);
      await review.getByRole("button", { name: "Cancel" }).click();
      await expect(field).toHaveValue("Draft to keep");
      expect(await writes(page)).toBeNull();
    }
    await page.setViewportSize({ width: 390, height: 420 });
    await upload.setInputFiles({
      name: "local.TXT",
      mimeType: "text/plain",
      buffer: Buffer.from("# Replacement"),
    });
    const use = page.getByRole("button", { name: "Replace draft" });
    await expect(use).toBeInViewport({ ratio: 1 });
    await use.click();
    await expect(field).toHaveValue("# Replacement");
    await expect(inside(page, "Save notes")).toBeInViewport({ ratio: 1 });
    expect(await writes(page)).toBeNull();
    await inside(page, "Save notes").click();
    await expect(heading(page, "Replacement")).toBeVisible();
    expect(await writes(page)).toBe("1");
  });

  test("a lost receipt never repeats an append, and a refresh reads the actual saved notes", async ({
    page,
  }) => {
    await manage(page, { dropEditReceipt: true });
    await inside(page, "Append notes").click();
    await page
      .getByLabel("Additional notes")
      .fill("Check the microphone again.");
    await inside(page, "Append notes").click();
    await expect(dialog(page).getByRole("alert")).toContainText(
      "Couldn’t confirm",
    );
    await expect(inside(page, "Copy draft")).toBeVisible();
    await expect(inside(page, "Append notes")).toHaveCount(0);
    await inside(page, "Refresh meeting").click();
    await inside(page, "Discard changes").click();
    await expect(
      page.locator(".reading").getByText("Check the microphone again."),
    ).toHaveCount(1);
    await expect(heading(page, "Decisions")).toBeVisible();
    expect(await writes(page)).toBe("1");
  });

  test("the editor preserves a conflicting copy without replacing the current version", async ({
    page,
  }) => {
    await manage(page, { conflict: true });
    await inside(page, "Edit notes").click();
    await page
      .getByLabel("Meeting notes", { exact: true })
      .fill("Conflict draft");
    await inside(page, "Save notes").click();
    await expect(dialog(page)).toContainText("This meeting changed");
    await expect(page.getByLabel("Meeting notes", { exact: true })).toHaveValue(
      "Conflict draft",
    );
    await expect(inside(page, "Save notes")).toHaveCount(0);
    await inside(page, "Cancel").click();
    await inside(page, "Discard changes").click();
    await expect(heading(page, "Decisions")).toBeVisible();
    expect(await writes(page)).toBeNull();
  });

  test("archive and restore are reversible in a short window and update recents", async ({
    page,
  }) => {
    await manage(page);
    await page.setViewportSize({ width: 390, height: 420 });
    await inside(page, "Archive meeting").click();
    await expect(inside(page, "Archive")).toBeInViewport({ ratio: 1 });
    await inside(page, "Archive").click();
    await expect(page.locator(".metadata")).toContainText("Archived");
    const header = page.locator(".meeting-header");
    await expect
      .poll(() =>
        header.evaluate((node) => node.scrollWidth - node.clientWidth),
      )
      .toBe(0);
    await header.getByRole("button", { name: "My meetings" }).click();
    await expect(list(page).getByText("Weekly planning")).toHaveCount(0);
    await button(page, "Filters").click();
    await page
      .getByRole("combobox", { name: "Show", exact: true })
      .selectOption("archived");
    await list(page).getByText("Weekly planning").click();
    await button(page, "Manage meeting").click();
    await inside(page, "Restore meeting").click();
    await inside(page, "Restore").click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator(".metadata")).not.toContainText("Archived");
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(page.getByLabel("Search loaded meetings")).toBeFocused();
    await expect(list(page).getByText("Weekly planning")).toHaveCount(0);
    await expect(
      page.getByRole("combobox", { name: "Show", exact: true }),
    ).toHaveValue("archived");
    expect(await writes(page)).toBe("2");
  });

  test("closing a pending edit approval releases the request and preserves the existing account", async ({
    page,
  }) => {
    await manage(page, { editAllowed: false, holdFirstApproval: true });
    await inside(page, "Allow changes").click();
    await expect(inside(page, "Cancel request")).toBeVisible();
    await expect(dialog(page).getByRole("link")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("canceledApproval")))
      .toBe("true");
    expect(
      await page.evaluate(() => localStorage.getItem("approval")),
    ).toBeNull();
    await button(page, "Manage meeting").click();
    await inside(page, "Allow changes").click();
    await expect(inside(page, "Edit notes")).toBeEnabled();
    expect(await writes(page)).toBeNull();
  });

  test("canceling edit consent leaves the meeting unchanged", async ({
    page,
  }) => {
    await manage(page, { editAllowed: false, cancelEdit: true });
    await inside(page, "Allow changes").click();
    await expect(dialog(page).getByRole("alert")).toHaveText(
      "Edit approval canceled.",
    );
    await expect(inside(page, "Archive meeting")).toHaveCount(0);
    expect(await writes(page)).toBeNull();
  });

  test("viewers and Discord meetings never offer personal edits", async ({
    page,
  }) => {
    await open(page, { viewer: true, editAllowed: true });
    for (const name of [
      /Weekly planning/,
      /Showcase rehearsal/,
      /Community call/,
    ]) {
      await nav(page).getByRole("button", { name }).click();
      await expect(page.locator(".meeting-header h1")).toHaveText(name);
      await expect(button(page, "Manage meeting")).toHaveCount(0);
    }
    expect(await writes(page)).toBeNull();
  });

  test("even a personal owner cannot edit or export during capture", async ({
    page,
  }) => {
    await open(page, { editAllowed: true });
    await button(page, "Record").click();
    await nav(page)
      .getByRole("button", { name: /Weekly planning/ })
      .click();
    await expect(page.locator(".meeting-header h1")).toHaveText(
      "Weekly planning",
    );
    await expect(button(page, "Stop and upload")).toBeVisible();
    await expect(button(page, "Export meeting")).toHaveCount(0);
    await expect(button(page, "Manage meeting")).toHaveCount(0);
    expect(await writes(page)).toBeNull();
  });
  test("an offline edit keeps the note text available for copying and cannot retry a hidden write", async ({
    page,
  }) => {
    await manage(page);
    await inside(page, "Edit notes").click();
    await emit(page, "offline", true);
    const draft = page.getByLabel("Meeting notes", { exact: true });
    await draft.fill("My offline notes");
    await inside(page, "Save notes").click();
    await expect(dialog(page).getByRole("alert")).toContainText(
      "Couldn’t confirm",
    );
    await expect(draft).toHaveValue("My offline notes");
    await expect(inside(page, "Copy draft")).toBeVisible();
    await expect(inside(page, "Save notes")).toHaveCount(0);
    await emit(page, "offline", false);
    expect(await writes(page)).toBeNull();
  });
});
