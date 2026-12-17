import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

export async function expectDocumentFitsViewport(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}

export async function expectDocumentScrolls(page: Page) {
  const scroll = await page.evaluate(() => {
    const element = document.scrollingElement!;
    const canScroll = element.scrollHeight > element.clientHeight;
    element.scrollTop = 200;
    return { canScroll, top: element.scrollTop };
  });
  expect(scroll.canScroll).toBe(true);
  expect(scroll.top).toBeGreaterThan(0);
}
