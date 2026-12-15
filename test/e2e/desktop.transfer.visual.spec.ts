import { expect, test, type Page } from "@playwright/test";
import { studioData } from "../desktop/studioData";
import { installStudioFixture } from "../desktop/studioFixture";
import {
  configureStudio,
  button,
  heading,
  list,
  emit,
  nav,
  open,
  stop,
  time,
} from "../desktop/studioPage";

const draftStart = "2025-01-01T11:50:00.000Z";

const release = (
  page: Page,
  event: "studio-inputs-stopped" | "studio-upload-finished",
) => page.evaluate((name) => window.dispatchEvent(new Event(name)), event);

async function stopAndWait(page: Page) {
  await open(page, { holdTransfer: true });
  await button(page, "Record").click();
  await expect(stop(page)).toBeEnabled();
  await stop(page).click();
  await expect(heading(page, "Stopping recording")).toBeVisible();
}

test.describe("Desktop recording handoff @visual", () => {
  configureStudio({ width: 1080, height: 760 }, "UTC");

  test("compact desktop update leaves room for the timer and returns after the receipt", async ({
    page,
  }) => {
    await open(page, { holdTransfer: true, update: "0.2.1-beta.42" });
    await page.setViewportSize({ width: 390, height: 420 });
    await page.getByLabel("Layout", { exact: true }).selectOption("Compact");
    const updates = page.getByRole("region", { name: "Desktop updates" });
    await expect(updates).toBeVisible();
    await button(page, "Record").click();
    await expect(stop(page)).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("timer")).toBeInViewport({ ratio: 1 });
    await expect(updates).toBeHidden();
    await stop(page).click();
    await expect(heading(page, "Stopping recording")).toBeVisible();
    await expect(updates).toBeHidden();
    await release(page, "studio-inputs-stopped");
    await expect(heading(page, "Uploading recording")).toBeVisible();
    await expect(updates).toBeHidden();
    await release(page, "studio-upload-finished");
    await expect(page.getByText("Upload received.")).toBeVisible();
    await expect(button(page, "Install and restart")).toBeEnabled();
  });

  test("stop waits for both inputs and an upload receipt without showing stale audio levels", async ({
    page,
  }) => {
    await stopAndWait(page);
    await page.setViewportSize({ width: 390, height: 420 });
    await expect(heading(page, "Stopping recording")).toBeInViewport({
      ratio: 1,
    });
    await expect(page.getByRole("meter")).toHaveCount(0);
    await expect(page.getByRole("timer")).toHaveCount(0);
    await expect(stop(page)).toHaveCount(0);
    await emit(page, "recording-sources-stopped", "another-recording");
    await button(page, "Close window").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toHaveAccessibleName("Stopping recording");
    await button(page, "Got it").click();
    await expect(
      page.getByText("Recording stopped.", { exact: false }),
    ).toHaveCount(0);
    await release(page, "studio-inputs-stopped");
    await expect(heading(page, "Uploading recording")).toBeInViewport({
      ratio: 1,
    });
    await expect(page.getByText(/Recording stopped\./)).toBeInViewport({
      ratio: 1,
    });
    await expect(button(page, "Minimize Chronote")).toBeInViewport({
      ratio: 1,
    });
    await expect(page.getByText("Receiving audio")).toHaveCount(0);
    await expect(button(page, "Record")).toHaveCount(0);
    await expect(page.getByText("Upload received.")).toHaveCount(0);
    await expect(page.locator(".stage .on-air, .recording-dock")).toHaveCount(
      0,
    );
    await button(page, "Close window").click();
    await expect(dialog).toHaveAccessibleName("Finishing your upload");
    await button(page, "Got it").click();
    await release(page, "studio-upload-finished");
    await expect(page.getByText("Upload received.")).toBeVisible();
    await expect(button(page, "Record")).toBeEnabled();
  });

  test("browsing during the upload keeps a way back and a failed transfer offers the saved copy", async ({
    page,
  }) => {
    await stopAndWait(page);
    await release(page, "studio-inputs-stopped");
    await expect(heading(page, "Uploading recording")).toBeVisible();
    await nav(page)
      .getByRole("button", { name: /Weekly planning/ })
      .click();
    await expect(heading(page, "Decisions")).toBeVisible();
    await expect(button(page, "Settings")).toBeDisabled();
    await expect(page.getByRole("meter")).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 420 });
    await expect(button(page, "View progress")).toBeInViewport({ ratio: 1 });
    await button(page, "View progress").click();
    await expect(heading(page, "Uploading recording")).toBeVisible();
    await emit(page, "offline", true);
    await release(page, "studio-upload-finished");
    await expect(button(page, "Retry upload")).toBeInViewport({ ratio: 1 });
    await expect(page.getByText("Upload received.")).toHaveCount(0);
    await emit(page, "offline", false);
    await button(page, "Retry upload").click();
    await expect(page.getByText("Upload received.")).toBeVisible();
    expect(
      await page.evaluate(() => localStorage.getItem("retryDestination")),
    ).toBe("false");
  });

  test("an older draft names the destination and sends nothing until confirmed", async ({
    page,
  }) => {
    await open(page, { legacyRecording: true, otherAccount: true });
    await nav(page)
      .getByRole("button", { name: /Saved locally/ })
      .click();
    await expect(page.getByText(/belong to another account/)).toBeVisible();
    await page.setViewportSize({ width: 390, height: 420 });
    const retry = button(page, "Retry upload");
    const dialog = page.getByRole("dialog", { name: "Confirm upload account" });
    const submitted = () =>
      page.evaluate(() => localStorage.getItem("retryDestination"));
    const draft = page.getByRole("article").filter({ has: retry });
    await expect(draft.locator("time")).toHaveAttribute("datetime", draftStart);
    await retry.click();
    await expect(dialog.locator("time")).toHaveAttribute(
      "datetime",
      draftStart,
    );
    await expect(dialog).toContainText("Visual Tester");
    await expect(dialog).toContainText("127.0.0.1");
    await expect(button(page, "Upload here")).not.toBeFocused();
    await expect(button(page, "Cancel")).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(retry).toBeFocused();
    await retry.click();
    await button(page, "Cancel").click();
    expect(await submitted()).toBeNull();
    await retry.click();
    await button(page, "Upload here").click();
    await expect(page.getByText("Upload received.")).toBeVisible();
    expect(await submitted()).toBe("true");
  });

  test("an account switch explains why other drafts are hidden without showing their details", async ({
    page,
  }) => {
    await open(page, { otherAccount: true });
    await nav(page)
      .getByRole("button", { name: /Saved locally/ })
      .click();
    await expect(page.getByText(/belong to another account/)).toBeVisible();
    await expect(heading(page, "No saved recordings")).toHaveCount(0);
    await expect(page.locator(".retained-recording-card")).toHaveCount(0);
    await expect(button(page, "Retry upload")).toHaveCount(0);
    await expect(button(page, "Open folder")).toHaveCount(0);
  });

  test("the result follows the upload while reading another meeting and opens only on request", async ({
    page,
  }) => {
    await stopAndWait(page);
    await release(page, "studio-inputs-stopped");
    await nav(page)
      .getByRole("button", { name: /Weekly planning/ })
      .click();
    await expect(heading(page, "Weekly planning")).toBeVisible();
    await release(page, "studio-upload-finished");
    const strip = page.locator(".transfer-strip");
    await expect(strip.getByRole("status")).toHaveText("Preparing notes");
    await page.setViewportSize({ width: 390, height: 420 });
    await expect(strip.getByRole("status")).toHaveText("Notes ready", {
      timeout: 16000,
    });
    await expect(heading(page, "Weekly planning")).toBeVisible();
    await expect(button(page, "View notes")).toBeInViewport({ ratio: 1 });
    await button(page, "View notes").click();
    await expect(heading(page, "Personal recording")).toBeVisible();
    await expect(heading(page, "Decisions")).toBeVisible();
    await expect(strip).toHaveCount(0);
  });

  test("opening the finished recording from My meetings acknowledges its notification", async ({
    page,
  }) => {
    await stopAndWait(page);
    await release(page, "studio-inputs-stopped");
    await button(page, "My meetings").click();
    await release(page, "studio-upload-finished");
    const strip = page.locator(".transfer-strip");
    await expect(strip.getByRole("status")).toHaveText("Notes ready", {
      timeout: 16000,
    });
    await list(page)
      .getByRole("button", { name: /Personal recording/ })
      .click();
    await expect(heading(page, "Personal recording")).toBeVisible();
    await expect(strip).toHaveCount(0);
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(heading(page, "My meetings")).toBeVisible();
    await expect(strip).toHaveCount(0);
  });

  test("recording details stay editable offline and survive browsing, upload failure and retry", async ({
    page,
  }) => {
    await open(page);
    const title = page.getByLabel("Title", { exact: true });
    const tags = page.getByLabel("Tags", { exact: true });
    await title.fill("First idea");
    await button(page, "Record").click();
    await button(page, "Details").click();
    await expect(title).toHaveValue("First idea");
    await title.fill("Prototype review");
    await tags.fill("trials, audio, trials");
    await button(page, "My meetings").click();
    await button(page, "Back to recording").click();
    await button(page, "Details").click();
    await expect(title).toHaveValue("Prototype review");
    await expect(heading(page, "First idea")).toBeVisible();
    await emit(page, "offline", true);
    await button(page, "Save details").click();
    await expect(heading(page, "Prototype review")).toBeVisible();
    await expect(tags).toHaveValue("trials, audio");
    await expect(page.getByText("Saved on this computer.")).toBeVisible();
    await title.fill("Unsaved change");
    await button(page, "Revert").click();
    await expect(title).toHaveValue("Prototype review");
    await stop(page).click();
    await expect(button(page, "Retry upload")).toBeVisible();
    await expect(
      page.getByText("Prototype review", { exact: true }),
    ).toBeVisible();
    await emit(page, "offline", false);
    await button(page, "Retry upload").click();
    await expect(button(page, "View notes")).toBeEnabled({ timeout: 15000 });
    await button(page, "View notes").click();
    await expect(heading(page, "Prototype review")).toBeVisible();
    await expect(page.getByText("audio", { exact: true })).toBeVisible();
    await expect(page.getByText("trials", { exact: true })).toHaveCount(1);
  });

  test("in Compact invalid or unsaved details never prevent Stop or replace the saved title", async ({
    page,
  }) => {
    await open(page);
    const title = page.getByLabel("Title", { exact: true });
    await title.fill("Verified title");
    await button(page, "Record").click();
    await button(page, "Show captions").click();
    await button(page, "Turn on captions").click();
    const feed = page.getByRole("region", { name: "Transcript text" });
    await expect(feed).toBeVisible();
    const details = button(page, "Details");
    await details.click();
    await expect(feed).toBeVisible();
    await expect(details).toHaveAttribute("aria-expanded", "true");
    await details.click();
    await page.setViewportSize({ width: 390, height: 420 });
    await expect(details).toBeInViewport({ ratio: 1 });
    await details.click();
    await expect(feed).toBeHidden();
    await page.keyboard.press("Control+f");
    await title.fill("x".repeat(101));
    const save = button(page, "Save details");
    await expect(save).toBeDisabled();
    await expect(stop(page)).toBeInViewport({ ratio: 1 });
    await title.fill("New title");
    await page.getByLabel("Tags", { exact: true }).fill("long".repeat(13));
    await expect(save).toBeDisabled();
    await page.getByLabel("Tags", { exact: true }).fill("test");
    await emit(page, "fail-details", true);
    await save.click();
    await expect(page.getByText(/Couldn’t save details/)).toBeInViewport({
      ratio: 1,
    });
    await expect(heading(page, "Verified title")).toBeVisible();
    await button(page, "Live transcript").click();
    await expect(feed).toBeVisible();
    await expect(feed).toContainText("System/Other");
    await expect(
      page.getByRole("textbox", { name: "Find in transcript" }),
    ).toHaveCount(0);
    await details.click();
    await expect(title).toHaveValue("New title");
    await expect(stop(page)).toBeInViewport({ ratio: 1 });
    await stop(page).click();
    await expect(button(page, "View notes")).toBeEnabled({ timeout: 15000 });
    await button(page, "View notes").click();
    await expect(heading(page, "Verified title")).toBeVisible();
  });

  test("a damaged recording folder stays visible without upload or delete actions", async ({
    page,
  }) => {
    await open(page, { filesOnly: true, paused: true });
    await nav(page)
      .getByRole("button", { name: /Saved locally/ })
      .click();
    const folder = page
      .getByRole("article")
      .filter({ hasText: "Check recording folder" });
    await expect(folder.getByRole("button", { name: "Delete" })).toHaveCount(0);
    await expect(
      folder.getByRole("button", { name: "Retry upload" }),
    ).toHaveCount(0);
    await expect(page.getByText("Saved planning call")).toBeVisible();
    await expect(button(page, "Retry upload")).toBeDisabled();
    await page.setViewportSize({ width: 390, height: 420 });
    const reveal = folder.getByRole("button", { name: "Open folder" });
    await expect(reveal).toBeInViewport({ ratio: 1 });
    await reveal.click();
    expect(
      await page.evaluate(() => localStorage.getItem("retainedAction")),
    ).toBe("open_retained_recording");
    await folder.getByText("Folder location").click();
    await expect(folder.locator("code")).toContainText("f1135000");
    await expect(heading(page, "No saved recordings")).toHaveCount(0);
  });

  test("deleting a local draft identifies the recording, warns about the only copy and allows escape", async ({
    page,
  }) => {
    await open(page, { paused: true });
    await nav(page)
      .getByRole("button", { name: /Saved locally/ })
      .click();
    await page.setViewportSize({ width: 390, height: 420 });
    const remove = button(page, "Delete");
    const dialog = page.getByRole("dialog", {
      name: "Delete local recording?",
    });
    const deleted = () => page.evaluate(() => localStorage.getItem("deleted"));
    await remove.click();
    await expect(dialog).toContainText("Saved planning call");
    await expect(dialog.locator("time")).toHaveAttribute(
      "datetime",
      draftStart,
    );
    await expect(dialog).toContainText("only copy");
    await expect(button(page, "Delete local files")).not.toBeFocused();
    await expect(button(page, "Keep files")).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(remove).toBeFocused();
    await remove.click();
    await button(page, "Keep files").click();
    expect(await deleted()).toBeNull();
    await remove.click();
    await button(page, "Delete local files").click();
    await expect(heading(page, "No saved recordings")).toBeVisible();
    expect(await deleted()).toBe("original-recording");
  });

  test("an unfinished scan never reports an empty list and a stale response cannot hide recovered files", async ({
    page,
  }) => {
    await page.clock.install({ time });
    await page.addInitScript(installStudioFixture, {
      data: studioData(Date.parse(time)),
      signedIn: true,
      filesOnly: true,
      holdSavedScan: true,
    });
    await page.goto("http://127.0.0.1:1420");
    await expect(button(page, "Record")).toBeEnabled();
    await nav(page)
      .getByRole("button", { name: /Saved locally/ })
      .click();
    const empty = heading(page, "No saved recordings");
    await expect(page.getByText("Checking this computer…")).toBeVisible();
    await expect(empty).toHaveCount(0);
    await page.clock.fastForward(11000);
    await expect(page.getByRole("alert")).toContainText(
      "check saved recordings",
    );
    await expect(empty).toHaveCount(0);
    await button(page, "Refresh saved files").click();
    await expect(page.getByText("Check recording folder")).toBeVisible();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("studio-files-ready")),
    );
    await page.clock.fastForward(500);
    await expect(empty).toHaveCount(0);
    await expect(button(page, "Open folder")).toBeEnabled();
  });

  test("a late startup reply cannot replace the manual check after a timeout", async ({
    page,
  }) => {
    await page.clock.install({ time });
    await page.addInitScript(installStudioFixture, {
      data: studioData(Date.parse(time)),
      signedIn: true,
      holdRecorderStatus: true,
    });
    await page.goto("http://127.0.0.1:1420");
    await expect(button(page, "Checking…")).toBeVisible();
    await page.clock.fastForward(11000);
    await expect(button(page, "Check recorder")).toBeEnabled();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("studio-recorder-ready")),
    );
    await page.clock.fastForward(500);
    await expect(button(page, "Record")).toHaveCount(0);
    await button(page, "Check recorder").click();
    await expect(button(page, "Record")).toBeEnabled();
  });

  test("a failed recorder check never offers Record and can reconnect to the existing capture", async ({
    page,
  }) => {
    await page.addInitScript(installStudioFixture, {
      data: studioData(Date.parse(time)),
      preview: true,
      recorderUnavailable: true,
    });
    await page.goto("http://127.0.0.1:1420");
    await expect(heading(page, "Couldn’t check the recorder")).toBeVisible();
    await expect(button(page, "Record")).toHaveCount(0);
    await expect(button(page, "Settings")).toBeDisabled();
    await emit(page, "recorder-unavailable", false);
    await button(page, "Check recorder").click();
    await expect(heading(page, "Design review")).toBeVisible();
    await expect(stop(page)).toBeEnabled();
    await expect(button(page, "Record")).toHaveCount(0);
  });
});
