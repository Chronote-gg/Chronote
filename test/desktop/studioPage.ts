import { expect, test, type Page } from "@playwright/test";
import { studioData, type Scenario } from "./studioData";
import { installStudioActions } from "./studioActions";
import { installStudioFixture } from "./studioFixture";

export function configureStudio(
  viewport = { width: 1040, height: 740 },
  timezoneId?: string,
) {
  test.skip(
    process.env.PW_VISUAL !== "true",
    "Needs the local Desktop web server",
  );
  test.use({
    viewport,
    reducedMotion: "reduce",
    ...(timezoneId ? { timezoneId } : {}),
  });
}

export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
export const heading = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true });
export const list = (page: Page) => page.locator(".library-page");
export const nav = (page: Page) =>
  page.getByRole("navigation", { name: "Workspace" });
export const meter = (page: Page) =>
  page.getByRole("meter", { name: /System\/Other/ });
export const stop = (page: Page) => button(page, "Stop and upload");
export const time = "2025-01-01T12:00:00.000Z";
export const emit = (page: Page, name: string, payload: unknown) =>
  page.evaluate(
    ({ name, payload }) => {
      window.dispatchEvent(
        new CustomEvent("studio-simulate", { detail: { name, payload } }),
      );
    },
    { name, payload },
  );

export async function open(page: Page, options: Partial<Scenario> = {}) {
  await page.clock.setFixedTime(time);
  if (options.actions) await page.addInitScript(installStudioActions);
  await page.addInitScript(installStudioFixture, {
    data: studioData(Date.parse(time), options.actions ? "100001" : undefined),
    signedIn: true,
    ...options,
  });
  await page.goto("http://127.0.0.1:1420");
  await expect(button(page, "Record")).toBeEnabled();
}

export async function copyRehearsalMoment(page: Page) {
  await open(page);
  await nav(page)
    .getByRole("button", { name: /Showcase rehearsal/ })
    .click();
  await button(page, "Transcript").click();
  await button(page, "Copy link to Alex at 02:30").click();
}
