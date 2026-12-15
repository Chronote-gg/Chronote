import { expect, test } from "@playwright/test";
import { studioData } from "../desktop/studioData";
import { installStudioFixture } from "../desktop/studioFixture";
import {
  configureStudio,
  button,
  copyRehearsalMoment,
  heading,
  list,
  nav,
  meter,
  stop,
  time,
  emit,
  open,
} from "../desktop/studioPage";

test.describe("Desktop Studio @visual", () => {
  configureStudio({ width: 1080, height: 760 }, "UTC");
  test("closing a sign-in tab lets the user cancel and retry in a small window", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 420 });
    await page.addInitScript(installStudioFixture, {
      data: studioData(Date.parse(time)),
      holdFirstApproval: true,
    });
    await page.goto("http://127.0.0.1:1420");
    const login = button(page, "Sign in with Chronote");
    await login.click();
    await expect(heading(page, "Check your browser")).toBeVisible();
    await expect(page.getByRole("status")).toContainText(
      "Waiting for your browser",
    );
    const cancel = button(page, "Cancel sign-in");
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await cancel.click();
    await expect(login).toBeEnabled();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(button(page, "Record")).toHaveCount(0);
    expect(
      await page.evaluate(() => localStorage.getItem("canceledApproval")),
    ).toBe("true");
    await login.click();
    await expect(button(page, "Record")).toBeEnabled();
  });

  test("export notes or meeting data with a separate choice for the complete transcript", async ({
    page,
  }) => {
    await open(page);
    await nav(page)
      .getByRole("button", { name: /Weekly planning/ })
      .click();
    const launch = button(page, "Export meeting");
    const dialog = page.getByRole("dialog", { name: "Export meeting" });
    const contents = () =>
      page.evaluate(() => localStorage.getItem("copyContents") ?? "");
    async function save() {
      await button(page, "Save a copy").click();
      await expect(dialog.getByRole("status")).toHaveText("Copy saved.");
      await button(page, "Done").click();
      await expect(dialog).toHaveCount(0);
      return contents();
    }
    await launch.click();
    await expect(page.getByRole("radio", { name: "Notes" })).toBeChecked();
    const notes = await save();
    expect(notes).toContain("# Weekly planning");
    expect(notes).toContain("## Decisions");
    expect(notes).not.toContain("I can review");
    await launch.click();
    await page.getByRole("radio", { name: "Meeting data" }).check();
    await expect(page.getByLabel("Include transcript")).not.toBeChecked();
    const basic = JSON.parse(await save()).meeting;
    expect(basic.tags).toEqual(["Planning", "Design"]);
    expect(basic).not.toHaveProperty("events");
    expect(basic).not.toHaveProperty("transcript");
    expect(basic).not.toHaveProperty("turns");
    expect(basic).not.toHaveProperty("serverId");
    expect(basic).not.toHaveProperty("audioUrl");
    await launch.click();
    await page.getByRole("radio", { name: "Meeting data" }).check();
    await page.getByLabel("Include transcript").check();
    const included = JSON.parse(await save()).meeting;
    expect(included.events).toHaveLength(4);
    expect(included.events[1]).toMatchObject({
      speaker: "Robin",
      time: "00:20",
      type: "voice",
    });
    expect(included.events[1]).not.toHaveProperty("id");
    await launch.click();
    await page.getByRole("radio", { name: "Transcript" }).check();
    const text = await save();
    expect(text).toContain("00:20 Robin I can review");
    expect(text).not.toContain("## Decisions");
  });

  test("a change in transcript permission blocks a stale export, and offline access never writes cached notes", async ({
    page,
  }) => {
    await open(page);
    await nav(page)
      .getByRole("button", { name: /Showcase rehearsal/ })
      .click();
    await page.setViewportSize({ width: 390, height: 440 });
    await button(page, "Export meeting").click();
    const dialog = page.getByRole("dialog", { name: "Export meeting" });
    await dialog.getByRole("radio", { name: "Transcript" }).check();
    await expect(dialog).toContainText("chat and meeting events");
    await expect(button(page, "Save a copy")).toBeInViewport({ ratio: 1 });
    await emit(page, "deny-transcript", true);
    await button(page, "Save a copy").click();
    await expect(dialog.getByRole("alert")).toContainText(
      "Transcript access is off",
    );
    await dialog.getByRole("radio", { name: "Notes" }).check();
    await emit(page, "offline", true);
    await button(page, "Save a copy").click();
    await expect(dialog.getByRole("alert")).toContainText("Could not reach");
    expect(
      await page.evaluate(() => localStorage.getItem("copyContents")),
    ).toBeNull();
    await emit(page, "offline", false);
    await page.keyboard.press("Escape");
    await button(page, "Refresh meeting").click();
    await expect(button(page, "Side by side")).toHaveCount(0);
    await button(page, "Export meeting").click();
    await expect(
      dialog.getByRole("radio", { name: "Transcript" }),
    ).toBeDisabled();
    await dialog.getByRole("radio", { name: "Meeting data" }).check();
    await expect(dialog.getByLabel("Include transcript")).toHaveCount(0);
    await expect(button(page, "Save a copy")).toBeInViewport({ ratio: 1 });
    await button(page, "Save a copy").click();
    await expect(button(page, "Done")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("lastRead"))).toBe(
      "detail",
    );
  });

  test("canceling a save keeps the chosen format, and an empty transcript never produces a file", async ({
    page,
  }) => {
    await open(page, { cancelSave: true });
    await nav(page)
      .getByRole("button", { name: /Weekly planning/ })
      .click();
    await button(page, "Export meeting").click();
    await page.getByRole("radio", { name: "Transcript" }).check();
    await button(page, "Save a copy").click();
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("pickerOpened")))
      .toBe("text");
    await expect(button(page, "Save a copy")).toBeEnabled();
    await expect(page.getByRole("radio", { name: "Transcript" })).toBeChecked();
    await button(page, "Cancel").click();
    await nav(page).getByRole("button", { name: "My meetings" }).click();
    await button(page, "Filters").click();
    await page
      .getByRole("combobox", { name: "Show", exact: true })
      .selectOption("archived");
    await list(page).getByText("First sketch").click();
    await button(page, "Export meeting").click();
    await page.getByRole("radio", { name: "Transcript" }).check();
    await button(page, "Save a copy").click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
      "no transcript",
    );
    expect(
      await page.evaluate(() => localStorage.getItem("copyContents")),
    ).toBeNull();
  });

  test("import a saved file, protect an active upload and retry a lost receipt without uploading twice", async ({
    page,
  }) => {
    await open(page, { dropImportReceipt: true });
    await nav(page).getByRole("button", { name: "Upload media" }).click();
    const submit = button(page, "Upload and process");
    await expect(submit).toBeDisabled();
    await page.getByLabel("Title", { exact: true }).fill("Saved video");
    await button(page, "Choose file").click();
    await expect(page.getByText("Studio review.wav")).toBeVisible();
    await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
      "Saved video",
    );
    await page
      .getByLabel("Tags", { exact: true })
      .fill(" Review, Audio, Review ");
    const transfers = () =>
      page.evaluate(() => localStorage.getItem("fileTransfers"));
    expect(await transfers()).toBeNull();
    await page.clock.install({ time: new Date(time) });
    await page.clock.pauseAt(new Date("2025-01-01T12:00:02.000Z"));
    await submit.click();
    await page.clock.runFor(260);
    await expect(page.getByRole("progressbar")).toHaveAttribute("value", "48");
    await emit(page, "media-upload-progress", {
      selectionId: "stale",
      percent: 92,
    });
    await expect(page.getByRole("progressbar")).toHaveAttribute("value", "48");
    await button(page, "Close window").click();
    await expect(
      page.getByRole("dialog", { name: "Finishing your upload" }),
    ).toBeVisible();
    await button(page, "Got it").click();
    await page.clock.runFor(400);
    await expect(page.getByRole("alert")).toContainText("file was sent");
    await expect(page.getByLabel("Title", { exact: true })).toBeDisabled();
    await expect(button(page, "Change file")).toHaveCount(0);
    await button(page, "Check original upload").click();
    await expect(page.getByText("Upload received.")).toBeVisible();
    expect(await transfers()).toBe("1");
    for (let n = 0; n < 3; n++) {
      await page.clock.runFor(2200);
      await expect
        .poll(() =>
          page.evaluate(() =>
            Number(localStorage.getItem("uploadStatusChecks")),
          ),
        )
        .toBe(n + 1);
    }
    await page.clock.resume();
    await button(page, "View notes").click();
    await expect(heading(page, "Saved video")).toBeVisible();
    await expect(page.locator(".metadata .tag")).toHaveText([
      "Review",
      "Audio",
    ]);
  });

  test("import stays separate from recording, handles offline and never uploads on selection", async ({
    page,
  }) => {
    await open(page);
    await page.getByLabel("Tags", { exact: true }).fill("x".repeat(51));
    await expect(button(page, "Record")).toBeDisabled();
    await expect(page.getByRole("alert")).toContainText("50 characters");
    await page.getByLabel("Tags", { exact: true }).clear();
    await page
      .getByLabel("Title", { exact: true })
      .fill("Unfinished recording");
    await button(page, "Record").click();
    await nav(page).getByRole("button", { name: "Upload media" }).click();
    await expect(button(page, "Choose file")).toBeDisabled();
    await expect(stop(page)).toBeEnabled();
    await stop(page).click();
    await expect(page.getByText("Upload received.")).toBeVisible();
    await button(page, "My meetings").click();
    await list(page).getByRole("button", { name: "Upload media" }).click();
    await button(page, "Choose file").click();
    await page.getByLabel("Title", { exact: true }).fill("v".repeat(101));
    await expect(button(page, "Upload and process")).toBeDisabled();
    await expect(page.getByRole("alert")).toContainText("100 characters");
    await page.getByLabel("Title", { exact: true }).fill("My video");
    await emit(page, "offline", true);
    await button(page, "Upload and process").click();
    await expect(
      page.getByRole("alert").filter({ hasText: "original file" }),
    ).toBeVisible();
    await expect(page.getByText("Studio review.wav")).toBeVisible();
    await button(page, "Remove selection").click();
    await expect(page.getByText("Studio review.wav")).toHaveCount(0);
    await expect(button(page, "Upload and process")).toBeDisabled();
    expect(
      await page.evaluate(() => localStorage.getItem("fileTransfers")),
    ).toBeNull();
  });

  test("canceling the Windows picker leaves the file form idle at compact width", async ({
    page,
  }) => {
    await open(page, { cancelFilePicker: true });
    await nav(page).getByRole("button", { name: "Upload media" }).click();
    await page.setViewportSize({ width: 390, height: 610 });
    await button(page, "Choose file").click();
    await expect(button(page, "Upload and process")).toBeDisabled();
    await expect(page.getByRole("alert")).toHaveCount(0);
    const pageWidth = await page
      .locator(".import-page")
      .evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(pageWidth).toBeLessThanOrEqual(1);
    await page.getByRole("link", { name: "Upload in browser" }).click();
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("lastPortal")))
      .toContain("/portal/upload");
  });

  test("Compact shows both waveforms and lets the keyboard reach upload progress", async ({
    page,
  }) => {
    await open(page);
    await page.setViewportSize({ width: 390, height: 420 });
    await page.getByLabel("Layout", { exact: true }).selectOption("Compact");
    await button(page, "Record").click();
    const monitor = page.getByRole("region", { name: "Audio activity" });
    await expect(monitor.locator(".peaks")).toHaveCount(2);
    await expect(monitor.locator(".peaks").last()).toBeInViewport({ ratio: 1 });
    await button(page, "Show captions").focus();
    await page.keyboard.press("Tab");
    await expect(monitor).toBeFocused();
    await page.keyboard.press("End");
    await expect(monitor.getByText(/after upload\./)).toBeInViewport({
      ratio: 1,
    });
    await expect(stop(page)).toBeInViewport({ ratio: 1 });
  });

  test("read a Discord meeting without losing control of a personal recording", async ({
    page,
  }) => {
    await open(page);
    await page
      .getByRole("combobox", { name: "Mic", exact: true })
      .selectOption("mic-webcam");
    await page
      .getByRole("combobox", { name: "System/Other", exact: true })
      .selectOption("speaker-hdmi");
    await page.getByLabel("Title").fill("A personal recording");
    await button(page, "Record").click();
    await expect(heading(page, "Audio activity")).toBeVisible();
    await expect(
      page.locator(".monitor").getByText("Webcam Microphone"),
    ).toBeVisible();
    await expect(
      page.locator(".monitor").getByText("HDMI Display Audio"),
    ).toBeVisible();
    await expect(button(page, "Live transcript")).toHaveCount(0);
    await nav(page)
      .getByRole("button", { name: /Community call/ })
      .click();
    await expect(page.getByText(/covered courtyard/)).toBeVisible();
    await expect(page.getByText(/delivery slot/)).toBeVisible();
    await expect(stop(page)).toBeEnabled();
    await expect(meter(page)).toHaveAttribute("aria-valuenow", "41");
    await button(page, "Back to recording").click();
    await expect(heading(page, "A personal recording")).toBeVisible();
    await button(page, "Close window").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await button(page, "Keep recording").click();
    await expect(page.getByRole("timer")).toBeVisible();
    await emit(page, "desktop-close-blocked", null);
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Stop and upload" })
      .click();
    await expect(page.getByText("Upload received.")).toBeVisible();
    await expect(page.getByRole("timer")).toHaveCount(0);
    await expect(button(page, "View notes")).toBeEnabled({ timeout: 10000 });
    await button(page, "View notes").click();
    await expect(heading(page, "Decisions")).toBeVisible();
    await button(page, "Transcript").click();
    await page.getByLabel("Jump to chapter").selectOption("516");
    await expect(page.locator('[data-turn="line-8"]')).toBeFocused();
    await page.keyboard.press("Control+f");
    const search = page.getByLabel("Find in transcript");
    await search.fill("button");
    await expect(page.getByText("1 of 2")).toBeVisible();
    await search.press("Enter");
    await expect(page.getByText("2 of 2")).toBeVisible();
    await search.press("Escape");
    await expect(search).toHaveCount(0);
  });

  test("a caption revision replaces a draft, keeps finalized text and respects scrollback", async ({
    page,
  }) => {
    await open(page, { interim: true });
    await button(page, "Record").click();
    await button(page, "Show captions").click();
    await button(page, "Turn on captions").click();
    await expect(page.locator(".interim")).toHaveCount(1);
    await button(page, "Audio").click();
    await expect(heading(page, "Audio activity")).toBeVisible();
    await expect(stop(page)).toBeEnabled();
    await button(page, "Live transcript").click();
    await expect(page.locator(".interim")).toHaveCount(1);
    const send = async (events: unknown[], startedAt = time) =>
      emit(page, "local-lines", { startedAt, events });
    const turn = {
      id: "line-4",
      time: "07:59",
      offsetSeconds: 479,
      type: "voice",
      speaker: "Speaker 1",
    };
    await send(
      [{ ...turn, text: "From a different recording" }],
      "2024-01-01T12:00:00.000Z",
    );
    await expect(page.getByText("From a different recording")).toHaveCount(0);
    await send([{ ...turn, text: "Final caption" }]);
    await send([{ ...turn, draft: true, text: "Older draft" }]);
    await expect(page.locator(".interim")).toHaveCount(0);
    await expect(page.locator('[data-turn="line-4"]')).toHaveCount(1);
    await expect(page.getByText("Final caption")).toBeVisible();
    await send(
      Array.from({ length: 22 }, (_, i) => ({
        ...turn,
        id: "additional-" + i,
        text: "Synthetic thought " + i,
        offsetSeconds: 485 + i,
      })),
    );
    await expect(page.getByText("Synthetic thought 21")).toBeInViewport();
    const feed = page.getByRole("region", { name: "Transcript text" });
    await feed.evaluate((el) => (el.scrollTop = 0));
    const jump = button(page, "Jump to live");
    await expect(jump).toBeVisible();
    await send([
      { ...turn, id: "latest", offsetSeconds: 530, text: "Newest line" },
    ]);
    await expect(page.getByText("Newest line")).not.toBeInViewport();
    await jump.click();
    await expect(page.getByText("Newest line")).toBeInViewport();
    await page.getByLabel("Layout").selectOption("Focus");
    await expect(page.getByText("Newest line")).toBeInViewport();
    await page.getByLabel("Layout").selectOption("Compact");
    await button(page, "Keep on top").click();
    await expect(button(page, "Unpin window")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByText("Newest line")).toBeInViewport();
    await emit(page, "offline", true);
    await send([
      { ...turn, id: "offline", offsetSeconds: 531, text: "Still on this PC" },
    ]);
    await expect(page.getByText("Still on this PC")).toBeInViewport();
    await expect(stop(page)).toBeEnabled();
    await emit(page, "offline", false);
    await expect(page.getByText("Final caption")).toBeVisible();
    await button(page, "Show sidebar").click();
    await button(page, "My meetings").click();
    await expect(stop(page)).toBeInViewport();
  });

  test("Compact keeps Stop and both meters attached to the transcript after resizing", async ({
    page,
  }) => {
    await open(page);
    await button(page, "Record").click();
    await page.getByLabel("Layout", { exact: true }).selectOption("Compact");
    for (const [width, height] of [
      [1080, 960],
      [642, 420],
      [490, 560],
      [390, 420],
    ]) {
      await page.setViewportSize({ width, height });
      await expect(stop(page)).toBeInViewport({ ratio: 1 });
      await expect(meter(page)).toBeInViewport({ ratio: 1 });
      await expect(
        page.getByRole("meter", { name: /Mic/ }).last(),
      ).toBeInViewport({ ratio: 1 });
      // Resizing may wrap a label between two browser round trips.
      const layout = await page.evaluate(() => {
        const stage = document.querySelector(".stage")?.getBoundingClientRect();
        const dock = document
          .querySelector(".dock-frame")
          ?.getBoundingClientRect();
        if (!stage || !dock) throw Error("Missing recording layout");
        return {
          center: stage.x * 2 + stage.width,
          left: dock.left - stage.left,
          right: dock.right - stage.right,
          gap: dock.top - stage.bottom,
        };
      });
      expect(layout.center).toBeCloseTo(width, 0);
      expect(layout.left).toBe(0);
      expect(layout.right).toBe(0);
      expect(layout.gap).toBe(0);
    }
  });

  test("a window reload keeps Compact and its pin, then restores Focus without the pin", async ({
    page,
  }) => {
    await open(page);
    const mode = page.getByLabel("Layout", { exact: true });
    await mode.selectOption("Compact");
    await button(page, "Keep on top").click();
    await expect(button(page, "Unpin window")).toBeVisible();
    await page.reload();
    await expect(mode).toHaveValue("Compact");
    await expect(button(page, "Unpin window")).toBeEnabled();
    await mode.selectOption("Focus");
    await expect(button(page, "Unpin window")).toHaveCount(0);
    await page.reload();
    await expect(mode).toHaveValue("Focus");
    await mode.selectOption("Compact");
    await expect(button(page, "Keep on top")).toBeEnabled();
  });

  test("offline stop puts retry in view at the minimum Windows size", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 720, height: 560 });
    await open(page, { silent: true });
    const title = page.getByLabel("Title");
    await title.fill("Long title ".repeat(12));
    await expect(button(page, "Record")).toBeDisabled();
    await expect(
      page.getByText("Shorten the title to 100 characters or fewer."),
    ).toBeVisible();
    await title.fill("Long title ".repeat(9).trim());
    await button(page, "Record").click();
    await expect(page.getByText("No signal detected")).toBeVisible();
    await expect(meter(page)).toHaveAttribute("aria-valuenow", "0");
    await expect(meter(page)).toHaveAttribute(
      "aria-valuetext",
      "No signal detected",
    );
    await expect(stop(page)).toBeInViewport();
    await emit(page, "offline", true);
    await stop(page).click();
    const retry = button(page, "Retry upload");
    await expect(retry).toBeInViewport({ ratio: 1 });
    await expect(
      page.getByText(
        "8 of 10 audio segments confirmed. Retry sends only missing audio.",
      ),
    ).toBeVisible();
    await expect(page.getByText("Upload received.")).toHaveCount(0);
    await page.getByText("Recording files", { exact: true }).click();
    await expect(page.getByText(/8 of 10 confirmed/)).toBeVisible();
    await emit(page, "offline", false);
    await retry.click();
    await expect(page.getByText("Upload received.")).toBeVisible();
    await expect(retry).toHaveCount(0);
    await expect(page.getByLabel("Title")).toHaveValue("");
  });

  test("an account missing meeting consent keeps its recorder and can reconnect", async ({
    page,
  }) => {
    await open(page, { readOnlyProfile: true });
    await button(page, "My meetings").click();
    await expect(
      page.getByText("Reconnect your account to allow meeting access."),
    ).toBeVisible();
    expect(
      await page.evaluate(() => localStorage.getItem("lastRead")),
    ).toBeNull();
    await button(page, "Recorder").click();
    await button(page, "Record").click();
    await stop(page).click();
    await expect(page.getByText("Your meeting is ready.")).toBeVisible({
      timeout: 12000,
    });
    await expect(button(page, "View notes")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Open created meeting" }),
    ).toBeVisible();
    await button(page, "Settings").click();
    await button(page, "Sign out").click();
    await expect(heading(page, "Sign in to record")).toBeVisible();
    await expect(nav(page)).toHaveCount(0);
  });

  test("an interrupted next page can be retried, and losing consent clears the current meeting and sidebar", async ({
    page,
  }) => {
    await open(page, { pageSize: 2 });
    await button(page, "My meetings").click();
    const rows = list(page).locator(".meeting-row");
    await expect(rows).toHaveCount(2);
    await emit(page, "offline", true);
    await button(page, "Load more").click();
    await expect(page.getByRole("alert")).toContainText("Could not reach");
    await expect(rows).toHaveCount(2);
    await emit(page, "offline", false);
    await button(page, "Load more").click();
    await expect(rows).toHaveCount(4);
    await list(page).getByText("Weekly planning").click();
    await expect(heading(page, "Decisions")).toBeVisible();
    await emit(page, "deny-library", true);
    await button(page, "Refresh meeting").click();
    await expect(page.getByText(/Sign out and reconnect/)).toBeVisible();
    await expect(heading(page, "Decisions")).toHaveCount(0);
    await expect(page.getByText("Weekly planning")).toHaveCount(0);
    await expect(nav(page).getByText("Example studio")).toHaveCount(0);
    await button(page, "Recorder").click();
    await expect(button(page, "Record")).toBeEnabled();
  });

  for (const active of [false, true]) {
    test(
      "opening waits for native status before showing " +
        (active ? "an ongoing recording" : "Record"),
      async ({ page }) => {
        await page.addInitScript(installStudioFixture, {
          data: studioData(Date.parse(time)),
          signedIn: true,
          preview: active,
          holdRecorderStatus: true,
        });
        await page.goto("http://127.0.0.1:1420");
        const action = page.locator(".record-action-row button");
        await expect(action).toBeVisible();
        await expect(action).toBeDisabled();
        await expect(page.getByText(/Signed in as/)).toBeVisible();
        await expect(action).toHaveAccessibleName("Checking…");
        await expect(
          page.getByRole("status").filter({
            hasText: "Looking for a recording or upload in progress.",
          }),
        ).toBeVisible();
        await expect(button(page, "Record")).toHaveCount(0);
        await page.evaluate(() =>
          window.dispatchEvent(new Event("studio-recorder-ready")),
        );
        if (!active) {
          await expect(button(page, "Record")).toBeEnabled();
          await button(page, "Record").click();
        } else {
          await expect(heading(page, "Design review")).toBeVisible();
        }
        await expect(stop(page)).toBeEnabled();
        await expect(
          page.getByText("Looking for a recording or upload in progress."),
        ).toHaveCount(0);
      },
    );
  }

  test("a slow processing job leaves a manual status check and never starts a second upload", async ({
    page,
  }) => {
    await page.clock.install({ time });
    await page.addInitScript(installStudioFixture, {
      data: studioData(Date.parse(time)),
      signedIn: true,
      longProcessing: true,
    });
    await page.goto("http://127.0.0.1:1420");
    await button(page, "Record").click();
    await stop(page).click();
    await expect(page.getByText("Upload received.")).toBeVisible();
    await page.clock.fastForward(16 * 60 * 1000);
    await expect(page.getByText(/Processing is taking longer/)).toBeVisible();
    const checks = () =>
      page.evaluate(() => Number(localStorage.getItem("uploadStatusChecks")));
    const before = await checks();
    await page.clock.fastForward(30000);
    expect(await checks()).toBe(before);
    await button(page, "Check again").click();
    await page.clock.fastForward(3000);
    await expect.poll(checks).toBeGreaterThan(before);
    await expect(button(page, "Retry upload")).toHaveCount(0);
  });

  test("notes and filtered Discord events fit side by side and follow changes to the window", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (value: string) => {
            sessionStorage.setItem("synthetic-copy", value);
          },
        },
      });
    });
    await open(page);
    await nav(page)
      .getByRole("button", { name: /Showcase rehearsal/ })
      .click();
    await button(page, "Side by side").click();
    await expect(heading(page, "Run of show")).toBeInViewport();
    await expect(
      page.getByText("We should check both microphones together."),
    ).toBeInViewport();
    await button(page, "Filter transcript").click();
    const dialog = page.getByRole("dialog", { name: "Filter transcript" });
    await dialog
      .getByRole("combobox", { name: "Speaker" })
      .selectOption("Alex");
    await dialog.getByRole("button", { name: "Chat", exact: true }).click();
    await button(page, "Show 1 line").click();
    await expect(page.getByText("1 of 7 lines")).toBeVisible();
    await expect(
      page.getByText("The room is reserved until noon."),
    ).toBeVisible();
    await expect(page.getByText("I have the spare cables.")).toHaveCount(0);
    await button(page, "Copy matches").click();
    const clipboard = () =>
      page.evaluate(() => sessionStorage.getItem("synthetic-copy"));
    await expect
      .poll(clipboard)
      .toBe("02:30 Alex The room is reserved until noon.");
    const moment = button(page, "Copy link to Alex at 02:30");
    await moment.click();
    await expect
      .poll(clipboard)
      .toMatch(
        /\/portal\/meetings\/sample-studio\/team%23[^?]+\?eventId=message$/,
      );
    await button(page, "Clear filters").click();
    await expect(page.getByText("I have the spare cables.")).toBeVisible();
    await button(page, "Copy meeting link").click();
    const url = page
      .locator(".meeting-header")
      .getByRole("link", { name: "Open in Chronote" });
    await expect.poll(clipboard).toBe(await url.getAttribute("href"));
    await page.setViewportSize({ width: 720, height: 560 });
    await expect(button(page, "Side by side")).toHaveCount(0);
    await expect(heading(page, "Run of show")).toBeVisible();
    await page.setViewportSize({ width: 1080, height: 760 });
    await expect(button(page, "Side by side")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.locator(".speech")).toHaveCount(7);
    const firstLine = button(page, "Copy link to Robin at 00:02");
    await firstLine.focus();
    await firstLine.press("ArrowDown");
    await expect(button(page, "Copy link to Chronote at 00:03")).toBeFocused();
  });

  test("a blocked clipboard leaves a selectable moment link with ordinary access", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async () => {
            throw new Error("Clipboard blocked");
          },
        },
      });
    });
    await copyRehearsalMoment(page);
    const dialog = page.getByRole("dialog", {
      name: "Copy link to Alex at 02:30",
    });
    const copy = dialog.getByRole("textbox", { name: "Text to copy" });
    await expect(copy).toHaveValue(/team%23[^?]+\?eventId=message$/);
    await copy.focus();
    expect(
      await copy.evaluate(
        (field: HTMLTextAreaElement) =>
          field.selectionEnd - field.selectionStart,
      ),
    ).toBe((await copy.inputValue()).length);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("library scope, paging, archive and transcript policy stay separate", async ({
    page,
  }) => {
    await open(page, { pageSize: 2 });
    await button(page, "My meetings").click();
    await expect(list(page).locator(".meeting-row")).toHaveCount(2);
    await button(page, "Load more").click();
    await expect(list(page).locator(".meeting-row")).toHaveCount(4);
    await page.getByLabel("Search loaded meetings").fill("critique");
    const portal = nav(page).getByRole("link", {
      name: "Open Chronote meetings",
    });
    await expect(portal).toHaveAttribute(
      "href",
      /\/portal\/meetings\?q=critique$/,
    );
    await expect(list(page).locator(".meeting-row")).toHaveCount(1);
    await button(page, "Clear").click();
    await button(page, "Filters").click();
    await page
      .getByRole("combobox", { name: "Show", exact: true })
      .selectOption("archived");
    await expect(list(page).getByText("First sketch")).toBeVisible();
    await expect(portal).toHaveAttribute("href", /\?archive=archived$/);
    await nav(page)
      .getByRole("button", { name: "Example studio", exact: true })
      .click();
    await expect(heading(page, "Example studio")).toBeVisible();
    await expect(
      list(page).getByRole("link", { name: "Ask", exact: true }),
    ).toHaveAttribute("href", /\/portal\/server\/sample-studio\/ask$/);
    await page
      .getByRole("combobox", { name: "Channel", exact: true })
      .selectOption("team");
    await expect(portal).toHaveAttribute(
      "href",
      /\?scope=guild&serverId=sample-studio&channelId=team$/,
    );
    await button(page, "Load more").click();
    await list(page).getByText("Monthly review").click();
    await button(page, "Transcript").click();
    await expect(heading(page, "Transcript access is off")).toBeVisible();
    await expect(button(page, "Side by side")).toHaveCount(0);
    await button(page, "People").click();
    await expect(heading(page, "Attendees")).toBeVisible();
    await expect(heading(page, "Voices in the transcript")).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("lastRead"))).toBe(
      "detail",
    );
    await expect(
      page.getByRole("link", { name: "Listen in Chronote" }),
    ).toHaveCount(0);
  });

  test("settings owns updates, sign out clears the library and the source limit triggers upload", async ({
    page,
  }) => {
    await open(page, { update: "0.1.2" });
    await button(page, "Settings").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Check for updates" }).click();
    await expect(dialog.getByText("Version 0.1.2 is available.")).toBeVisible();
    await button(page, "Done").click();
    await nav(page)
      .getByRole("button", { name: /Weekly planning/ })
      .click();
    await expect(heading(page, "Decisions")).toBeVisible();
    await button(page, "People").click();
    await expect(
      page.locator("div.person").getByText("Jules", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: /^Jules \d+ voice line/ }).click();
    await expect(page.getByText("1 of 4 lines")).toBeVisible();
    await expect(
      page.getByText("I’ll collect feedback after the demo."),
    ).toBeVisible();
    await button(page, "Clear filters").click();
    await expect(page.locator(".speech")).toHaveCount(4);
    await button(page, "Recorder").click();
    await button(page, "Record").click();
    await expect(stop(page)).toBeVisible();
    await emit(page, "recording-limit-reached", { limitMillis: 7200000 });
    await expect(page.getByText("Upload received.")).toBeVisible();
    await button(page, "Settings").click();
    await button(page, "Sign out").click();
    await expect(page.getByText("Weekly planning")).toHaveCount(0);
  });
});
