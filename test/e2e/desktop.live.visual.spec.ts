import { expect, test, type Page } from "@playwright/test";
import { studioData } from "../desktop/studioData";
import { installStudioFixture } from "../desktop/studioFixture";
import {
  configureStudio,
  button,
  emit,
  heading,
  nav,
  stop,
  time,
} from "../desktop/studioPage";

async function enter(page: Page, recording = false) {
  await page.clock.install({ time });
  await page.addInitScript(installStudioFixture, {
    data: studioData(Date.parse(time)),
    signedIn: true,
  });
  await page.goto("http://127.0.0.1:1420");
  if (recording) await button(page, "Record").click();
  await nav(page)
    .getByRole("button", { name: /Community call/ })
    .click();
  await expect(page.getByText(/covered courtyard/)).toBeVisible();
  await page.clock.fastForward(2000);
  await expect(page.getByText(/delivery slot/)).toBeVisible();
  // Let the reader render and page through live text before freezing the timers
  // for the long recording and processing intervals.
  await page.clock.pauseAt(new Date(Date.parse(time) + 60_000));
}

test.describe("Following a Discord call in Desktop @visual", () => {
  configureStudio();

  test("a long call moves to processing and finished notes without losing the personal recorder", async ({
    page,
  }) => {
    await enter(page, true);
    await page.clock.fastForward(32 * 60_000);
    await expect(stop(page)).toBeEnabled();
    await expect(page.getByText(/delivery slot/)).toBeVisible();
    await emit(page, "discord-status", "processing");
    // The next live read ends before the regular 30-second details poll.
    await page.clock.fastForward(6500);
    await expect(heading(page, "Preparing your notes")).toBeVisible();
    await expect(nav(page).getByText("Live")).toHaveCount(0);
    await expect(page.getByText(/Live updates paused/)).toHaveCount(0);
    await expect(stop(page)).toBeInViewport();
    await page.clock.fastForward(12 * 60_000);
    await emit(page, "discord-status", "complete");
    await page.clock.fastForward(8000);
    await expect(heading(page, "Venue chosen")).toBeVisible();
    await expect(nav(page).getByText("Summer showcase")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Open live meeting" }),
    ).toHaveCount(0);
    await button(page, "Transcript").click();
    await expect(page.getByText(/delivery slot/)).toBeVisible();
    await expect(button(page, "Copy transcript")).toBeEnabled();
    await button(page, "Back to recording").click();
    await expect(stop(page)).toBeEnabled();
  });

  for (const [cause, explanation] of [
    [
      "live_unavailable",
      "The call may have ended or your access may have changed.",
    ],
    ["offline", "Check your connection, then try again."],
    ["rate_limited", "Too many requests. Try again in a moment."],
  ]) {
    test(`live interruption (${cause}) clears text and keeps retry and recording in reach`, async ({
      page,
    }) => {
      await enter(page, true);
      const interrupt = (enabled: boolean) =>
        cause === "offline"
          ? emit(page, "offline", enabled)
          : emit(page, "live-error", enabled ? cause : null);
      await interrupt(true);
      await page.clock.fastForward(6500);
      await expect(heading(page, "Live updates paused")).toBeVisible();
      await expect(page.getByText(explanation)).toBeVisible();
      await expect(page.getByText(/covered courtyard/)).toHaveCount(0);
      await expect(
        page.getByRole("region", { name: "Transcript text" }),
      ).toHaveCount(0);
      await page.setViewportSize({ width: 390, height: 420 });
      await expect(stop(page)).toBeInViewport({ ratio: 1 });
      const retry = button(page, "Retry");
      await expect(retry).toBeInViewport({ ratio: 1 });
      await interrupt(false);
      await retry.click();
      await expect(page.getByText(/covered courtyard/)).toBeVisible();
      await page.clock.fastForward(2000);
      await expect(page.getByText(/delivery slot/)).toBeVisible();
      await expect(retry).toHaveCount(0);
      await expect(stop(page)).toBeEnabled();
    });
  }

  test("a hidden transcript is cleared at the next read without losing permitted notes", async ({
    page,
  }) => {
    await enter(page);
    await emit(page, "deny-transcript", true);
    await page.clock.fastForward(6500);
    await expect(heading(page, "Transcript access is off")).toBeVisible();
    await expect(page.getByText(/covered courtyard/)).toHaveCount(0);
    await emit(page, "discord-status", "complete");
    await page.clock.fastForward(31_000);
    await expect(heading(page, "Venue chosen")).toBeVisible();
    await button(page, "Transcript").click();
    await expect(heading(page, "Transcript access is off")).toBeVisible();
    await expect(page.getByText(/delivery slot/)).toHaveCount(0);
  });

  test("a stalled processing job offers an explicit refresh and does not poll forever", async ({
    page,
  }) => {
    await enter(page);
    await emit(page, "discord-status", "processing");
    await page.clock.fastForward(6500);
    await expect(heading(page, "Preparing your notes")).toBeVisible();
    await page.clock.fastForward(16 * 60_000);
    await expect(page.getByText(/Automatic checks have paused/)).toBeVisible();
    await emit(page, "discord-status", "complete");
    await page.clock.fastForward(31_000);
    await expect(heading(page, "Venue chosen")).toHaveCount(0);
    await button(page, "Refresh meeting").click();
    await expect(heading(page, "Venue chosen")).toBeVisible();
  });

  test("a call that cannot be confirmed at the recording limit stops live reads", async ({
    page,
  }) => {
    await enter(page);
    await page.clock.fastForward(121 * 60_000);
    await expect(page.getByText(/Automatic checks have paused/)).toBeVisible();
    await expect(page.getByText(/delivery slot/)).toHaveCount(0);
    await emit(page, "discord-status", "complete");
    await button(page, "Try again").click();
    await expect(heading(page, "Venue chosen")).toBeVisible();
  });
});
