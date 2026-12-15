import { expect, test } from "@playwright/test";
import {
  configureStudio,
  button,
  open,
  emit,
  heading,
  nav,
  meter,
  stop,
} from "../desktop/studioPage";

test.describe("Desktop on-device captions @visual", () => {
  configureStudio();
  test("local captions need an explicit choice and can be cleared without stopping capture", async ({
    page,
  }) => {
    await open(page);
    const record = button(page, "Record");
    const primaryText = await record.evaluate(
      (el) => getComputedStyle(el).color,
    );
    await record.click();
    const choose = button(page, "Show captions");
    await expect(choose).toHaveAttribute("aria-pressed", "false");
    await choose.click();
    await expect(page.getByRole("dialog")).toContainText("English (US)");
    await expect(button(page, "Turn on captions")).toHaveCSS(
      "color",
      primaryText,
    );
    await button(page, "Cancel").click();
    expect(
      await page.evaluate(() => localStorage.getItem("local-caption-mode")),
    ).toBeNull();
    await choose.click();
    await button(page, "Turn on captions").click();
    const feed = page.getByRole("region", { name: "Transcript text" });
    await expect(feed).toContainText("System/Other");
    await expect(feed).not.toContainText("Speaker 1");
    await page.clock.setFixedTime(new Date("2025-01-01T12:02:30Z"));
    await expect(page.getByText("4/4 uploaded")).toBeVisible({ timeout: 7000 });
    await nav(page)
      .getByRole("button", { name: /Community call/ })
      .click();
    await expect(page.getByText(/covered courtyard/)).toBeVisible();
    await emit(page, "offline", true);
    const back = button(page, "Back to recording");
    await expect(back).toHaveAccessibleDescription(/Upload delayed/, {
      timeout: 7000,
    });
    await expect(stop(page)).toBeEnabled();
    await back.click();
    await expect(feed).toContainText("start with the recording view");
    await expect(
      page.getByText("Upload delayed", { exact: true }),
    ).toBeVisible();
    await expect(feed).toContainText("System/Other");
    await expect(stop(page)).toBeEnabled();
    await button(page, "Local draft, turn off captions").click();
    await button(page, "Keep captions").click();
    await expect(feed).toHaveCount(1);
    await button(page, "Local draft, turn off captions").click();
    await button(page, "Turn off and clear").click();
    await expect(feed).toHaveCount(0);
    await expect(heading(page, "Audio activity")).toBeVisible();
    await expect(page.getByText("4 segments saved locally")).toBeVisible();
    await expect(page.getByText("2 confirmed")).toBeVisible();
    await expect(
      page.getByText(/Chronote will retry when you stop/),
    ).toBeVisible();
    await expect(stop(page)).toBeEnabled();
    expect(
      await page.evaluate(() => localStorage.getItem("local-caption-mode")),
    ).toBe("false");
  });

  test("a missing local speech model leaves the original recording and upload controls available", async ({
    page,
  }) => {
    await open(page, { localSpeech: "missing" });
    await button(page, "Record").click();
    await button(page, "Show captions").click();
    await button(page, "Turn on captions").click();
    await expect(page.getByText(/couldn’t start/)).toBeVisible();
    await expect(button(page, "Live transcript")).toHaveCount(0);
    await expect(meter(page)).toHaveAttribute("aria-valuenow", "41");
    await button(page, "Clear local captions").click();
    await expect(button(page, "Show captions")).toBeVisible();
    await stop(page).click();
    await expect(page.getByText("Upload received.")).toBeVisible();
  });

  test("a slow caption preview warns about gaps and keeps Stop in reach in Compact", async ({
    page,
  }) => {
    await open(page, { localSpeech: "slow" });
    await page.setViewportSize({ width: 390, height: 420 });
    await button(page, "Record").click();
    await button(page, "Show captions").click();
    await expect(button(page, "Turn on captions")).toBeInViewport({ ratio: 1 });
    await button(page, "Turn on captions").click();
    await expect(page.getByText(/Some captions were skipped/)).toBeVisible();
    await expect(stop(page)).toBeInViewport({ ratio: 1 });
    const tabs = page.locator(".meeting-header .tabs");
    await expect
      .poll(() => tabs.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBe(0);
    await stop(page).click();
    await expect(page.getByText("Upload received.")).toBeVisible();
  });
});
