import { studioData, type Scenario } from "../desktop/studioData";
import { installStudioFixture } from "../desktop/studioFixture";
import { button, emit } from "../desktop/studioPage";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { applyVisualDefaults, waitForVisualReady } from "./visualUtils";

const runVisual = process.env.PW_VISUAL === "true";
const desktopUrl = "http://127.0.0.1:1420";

const expectDesktopScreenshot = async (
  page: Page,
  name: string,
): Promise<void> => {
  await waitForVisualReady(page);
  await expect(page).toHaveScreenshot(`${name}.png`, {
    fullPage: true,
    maxDiffPixels: 200,
  });
};

const installDesktopMock = async (
  page: Page,
  options: Omit<Scenario, "data"> = {},
) => {
  await page.addInitScript(installStudioFixture, {
    ...options,
    data: studioData(Date.parse("2025-01-01T12:00:00Z")),
  });
};

test.describe("desktop visual regression", () => {
  test.skip(!runVisual, "Visual regression disabled");

  test.use({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    timezoneId: "UTC",
    contextOptions: {
      reducedMotion: "reduce",
    },
  });

  test.beforeEach(async ({ page }) => {
    await applyVisualDefaults(page);
    await page.clock.setFixedTime(new Date("2025-01-01T12:00:00Z"));
  });

  test("desktop recorder flow @visual", async ({ page }) => {
    await installDesktopMock(page);
    await page.goto(desktopUrl);
    await expect(
      page.getByRole("heading", {
        name: "Sign in to record",
      }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Sign in with Chronote" }).click();
    await expect(page.getByRole("heading", { name: "Recorder" })).toBeVisible();
    await expect(page.getByText("Signed in as Visual Tester")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Open Chronote meetings" }),
    ).toHaveAttribute("href", "http://127.0.0.1:5173/portal/meetings");
    await page.getByLabel("Title").fill("Design review");
    await page.getByLabel("Tags").fill("desktop, visual");

    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings
      .getByRole("combobox", { name: "Microphone" })
      .selectOption("mic-default");
    await settings
      .getByRole("combobox", { name: "System output" })
      .selectOption("speaker-default");
    await page.getByRole("button", { name: "Done", exact: true }).click();

    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Stop and upload" }),
    ).toBeVisible();
    await expect(page.getByText("Recording started.")).toBeVisible();
    await expect(page.getByLabel("Mic signal level")).toHaveAttribute(
      "aria-valuenow",
      "74",
    );
    await expect(page.getByLabel("System/Other signal level")).toHaveAttribute(
      "aria-valuenow",
      "41",
    );
    const timer = page.getByRole("timer", { name: "Elapsed recording time" });
    await expect(timer).toHaveText("00:00:00");
    await expect(
      page.getByRole("button", { name: "Open meeting, Ctrl+K", exact: true }),
    ).toBeVisible();
    await expectDesktopScreenshot(page, "desktop-recording");
    await page.clock.setFixedTime(new Date("2025-01-01T12:04:09Z"));
    await expect(timer).toHaveText("00:04:09");

    await page.getByRole("button", { name: "Stop and upload" }).click();
    await expect(timer).toHaveCount(0);
    await expect(page.getByText("Upload received.")).toBeVisible();
    await expect(
      page.getByText(
        "Processing your meeting. This will update when notes are ready.",
      ),
    ).toBeVisible();
    await expect(page.getByText("Checking processing status...")).toBeVisible();
    await expect(
      page.getByText("Your meeting is processing. You can open it now."),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Open created meeting" }),
    ).toHaveAttribute(
      "href",
      "http://127.0.0.1:5173/portal/meetings/personal%3Auser-visual/personal%232025-01-01T12%3A00%3A00.000Z",
    );
    await expect(page.getByText("Your meeting is ready.")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Open created meeting" }),
    ).toHaveAttribute(
      "href",
      "http://127.0.0.1:5173/portal/meetings/personal%3Auser-visual/personal%232025-01-01T12%3A00%3A00.000Z",
    );
  });

  test("desktop recorder narrow layout @visual", async ({ page }) => {
    await installDesktopMock(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(desktopUrl);
    await page.getByRole("button", { name: "Sign in with Chronote" }).click();
    await expect(page.getByText("Signed in as Visual Tester")).toBeVisible();
    await expectDesktopScreenshot(page, "desktop-mobile-ready");
  });

  test("desktop update waits for recording and surfaces a withdrawn offer @visual", async ({
    page,
  }) => {
    await installDesktopMock(page, { update: "0.1.2" });
    await page.goto(desktopUrl);
    await expect(page.getByText("Version 0.1.2 is available.")).toBeVisible();
    await page.getByRole("button", { name: "Sign in with Chronote" }).click();
    const install = page.getByRole("button", { name: "Install and restart" });
    await expect(install).toBeEnabled();

    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect(install).toBeDisabled();
    await expect(
      page.getByRole("status").filter({
        hasText: "Finish recording or uploading before installing the update.",
      }),
    ).toBeVisible();

    await waitForVisualReady(page);
    await expect(
      page.getByRole("region", { name: "Desktop updates" }),
    ).toHaveScreenshot("desktop-update-recording.png");

    await page.getByRole("button", { name: "Stop and upload" }).click();
    await expect(install).toBeEnabled();
    await install.click();
    await expect(
      page.getByText("The update is no longer available."),
    ).toBeVisible();
    await expect(install).toHaveCount(0);
    await expect(page.getByText("Version 0.1.2 is available.")).toHaveCount(0);
    await button(page, "Check for updates").click();
    await expect(page.getByText("You're up to date.")).toBeVisible();
    await button(page, "Dismiss").click();
    await expect(
      page.getByRole("region", { name: "Desktop updates" }),
    ).toHaveCount(0);
  });

  test("desktop update can be put off mid-recording without interrupting upload @visual", async ({
    page,
  }) => {
    await installDesktopMock(page, { signedIn: true, update: "0.1.2" });
    await page.goto(desktopUrl);
    await button(page, "Record").click();
    const install = button(page, "Install and restart");
    await expect(install).toBeDisabled();
    await button(page, "Later").press("Enter");
    await expect(install).toHaveCount(0);
    await expect(page.getByRole("timer")).toBeVisible();
    await button(page, "Stop and upload").click();
    await expect(page.getByText("Upload received.")).toBeVisible();
    await expect(install).toHaveCount(0);
    await button(page, "Settings").click();
    await expect(install).toBeEnabled();
    expect(
      await page.evaluate(() => localStorage.getItem("updateChecks")),
    ).toBe("1");
  });

  test("desktop update can wait across sign-in and stays in Settings until relaunch @visual", async ({
    page,
  }) => {
    await installDesktopMock(page, { update: "0.2.1-beta.42" });
    await page.setViewportSize({ width: 390, height: 420 });
    await page.goto(desktopUrl);
    const version = page.getByText("Version 0.2.1-beta.42 is available.");
    await expect(version).toBeVisible();
    const login = button(page, "Sign in with Chronote");
    await expect(login).toBeInViewport({ ratio: 1 });
    await button(page, "Later").click();
    await login.click();
    await expect(button(page, "Record")).toBeEnabled();
    await expect(version).toHaveCount(0);
    await button(page, "Settings").click();
    await expect(
      page.getByRole("dialog").getByText("Version 0.2.1-beta.42 is available."),
    ).toBeVisible();
    await expect(button(page, "Install and restart")).toBeEnabled();
    expect(
      await page.evaluate(() => localStorage.getItem("updateChecks")),
    ).toBe("1");
    await button(page, "Done").click();
    await expect(version).toHaveCount(0);
    await page.reload();
    await expect(version).toBeVisible();
  });

  test("desktop update drops an unconfirmed version after the connection fails @visual", async ({
    page,
  }) => {
    await installDesktopMock(page, { signedIn: true, update: "0.1.2" });
    await page.goto(desktopUrl);
    const install = button(page, "Install and restart");
    await expect(install).toBeEnabled();
    await emit(page, "offline", true);
    await button(page, "Check for updates").click();
    await expect(page.getByText("Update service offline.")).toBeVisible();
    await expect(install).toHaveCount(0);
    await emit(page, "offline", false);
    await button(page, "Check for updates").click();
    await expect(install).toBeEnabled();
  });

  test("desktop retained paused draft @visual", async ({ page }) => {
    await installDesktopMock(page, { paused: true, pausedOnPoll: false });
    await page.goto(desktopUrl);
    await page.getByRole("button", { name: "Sign in with Chronote" }).click();
    await expect(
      page.getByText(
        "This draft is preserved and paused. Recovery is not available yet.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Retry upload" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Open folder" }),
    ).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Delete", exact: true }),
    ).toBeEnabled();
    await page.getByRole("button", { name: "Open folder" }).click();
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("retainedAction")))
      .toBe("open_retained_recording");
    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Stop and upload" }),
    ).toBeEnabled();
    await page.getByRole("button", { name: "Stop and upload" }).click();
    await expect(page.getByText("Draft paused.")).toBeVisible();
    await expect(page.getByText("Upload received.")).toHaveCount(0);
    await page.waitForTimeout(2300);
    expect(
      await page.evaluate(() => localStorage.getItem("uploadStatusChecks")),
    ).toBeNull();
    await expect(
      page.getByRole("button", { name: "Record", exact: true }),
    ).toBeEnabled();
  });

  test("desktop paused status stops polling @visual", async ({ page }) => {
    await installDesktopMock(page, { paused: false, pausedOnPoll: true });
    await page.goto(desktopUrl);
    await page.getByRole("button", { name: "Sign in with Chronote" }).click();
    await page.getByRole("button", { name: "Record", exact: true }).click();
    await page.getByRole("button", { name: "Stop and upload" }).click();
    await expect(page.getByText("Draft paused.")).toBeVisible();
    await expect(page.getByText("Upload received.")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Open created meeting" }),
    ).toHaveCount(0);
    await expect(
      page.getByText(
        "This draft is preserved and paused. Recovery is not available yet.",
      ),
    ).toBeVisible();
    await page.waitForTimeout(2300);
    expect(
      await page.evaluate(() => localStorage.getItem("uploadStatusChecks")),
    ).toBe("1");
    await expect(
      page.getByRole("button", { name: "Record", exact: true }),
    ).toBeEnabled();
  });
});
