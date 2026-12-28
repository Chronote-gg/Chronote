import { useFreeBilling, useIntroBilling } from "./billingMocks";
import { expect, test } from "./fixtures";
import { mockGuilds } from "./mockData";
import {
  expectDocumentFitsViewport,
  expectDocumentScrolls,
} from "./documentLayout";

test("mobile Home stacks complete plans and keeps direct purchase actions", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await useIntroBilling(page);
  await page.goto("/#plans");
  const cards = page.getByTestId("home-pricing-cards");
  await expect(cards).toBeVisible();
  const values = [
    [
      "free",
      "Free",
      "$0",
      "4 hours a week",
      "90 minutes",
      "All accessible meetings",
      "50 a month",
      "No",
    ],
    [
      "basic",
      "Basic",
      "$6 / mo",
      "20 hours a week",
      "2 hours",
      "All accessible meetings",
      "1,000 a month",
      "Yes",
    ],
    [
      "pro",
      "Pro",
      "$24 / mo",
      "No weekly limit",
      "2 hours",
      "All accessible meetings",
      "Unlimited",
      "Yes",
    ],
  ];
  const labels = [
    "Recording",
    "Longest meeting",
    "Ask searches",
    "Text to speech",
    "Live voice",
  ];
  for (const [tier, title, price, ...features] of values) {
    const card = page.getByTestId(`home-plan-${tier}`);
    await expect(
      card.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    await expect(card.getByText(price, { exact: true })).toBeVisible();
    for (const [index, value] of features.entries())
      await expect(
        card.getByText(`${labels[index]}: ${value}`, { exact: true }),
      ).toBeVisible();
  }
  await expect(page.getByTestId("basic-intro-terms")).toHaveCount(1);
  await expect(page.getByTestId("home-cta-basic")).toHaveCount(1);
  await expect(page.getByTestId("home-cta-pro")).toHaveCount(1);
  await expect(
    page.getByText("Scroll sideways to compare all plans."),
  ).toHaveCount(0);
  const bounds = await cards
    .locator(":scope > [data-testid]")
    .evaluateAll((elements) =>
      elements.map((element) => {
        const box = element.getBoundingClientRect();
        return {
          top: box.top,
          bottom: box.bottom,
          left: box.left,
          right: box.right,
        };
      }),
    );
  expect(bounds).toHaveLength(3);
  expect(bounds[1].top).toBeGreaterThan(bounds[0].bottom);
  expect(bounds[2].top).toBeGreaterThan(bounds[1].bottom);
  expect(bounds.every((box) => box.left >= 0 && box.right <= 390)).toBe(true);
  await expectDocumentFitsViewport(page);
  const scroll = await page.evaluate(() => {
    const element = document.scrollingElement!;
    const before = element.scrollTop;
    element.scrollTop = before + 100;
    return {
      height: element.scrollHeight,
      client: element.clientHeight,
      before,
      after: element.scrollTop,
    };
  });
  expect(scroll.height).toBeGreaterThan(scroll.client);
  expect(scroll.after).toBeGreaterThan(scroll.before);
  await page.getByTestId("home-cta-pro").click();
  await expect(page).toHaveURL(
    /plan=pro.*interval=month.*source=homepage_pricing/,
  );
  await page.goto("/#plans");
  await page
    .getByTestId("home-billing-period")
    .getByText("Annual", { exact: true })
    .click();
  await expect(page.getByTestId("home-plan-basic")).toContainText("$60 / yr");
  await expect(page.getByTestId("home-plan-pro")).toContainText("$240 / yr");
  await page.getByTestId("home-cta-basic").click();
  await expect(page).toHaveURL(
    /plan=basic.*interval=year.*source=homepage_pricing/,
  );
});

for (const width of [320, 768, 993, 1199, 1201, 1280]) {
  test(`purchase keeps three equal cards or one stack and reachable header at ${width}px`, async ({
    page,
  }) => {
    await useFreeBilling(page);
    await page.setViewportSize({ width, height: 600 });
    await page.goto(`/upgrade/select-server?serverId=${mockGuilds.ddm.id}`);
    await expect(
      page.getByRole("button", { name: "Continue with Basic" }),
    ).toBeEnabled();
    const period = page.getByTestId("upgrade-billing-period");
    const centered = await period.evaluate((element) => {
      const control = element.getBoundingClientRect();
      const purchase = element
        .closest('[data-testid="upgrade-purchase"]')!
        .getBoundingClientRect();
      return Math.abs(
        control.x + control.width / 2 - purchase.x - purchase.width / 2,
      );
    });
    expect(centered).toBeLessThan(2);
    const labelHeights = await period
      .locator("label")
      .evaluateAll((labels) =>
        labels.map((label) => label.getBoundingClientRect().height),
      );
    expect(Math.max(...labelHeights) - Math.min(...labelHeights)).toBeLessThan(
      2,
    );
    for (const label of await period.locator("label").all()) {
      const box = await label.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(
        await label.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
    }
    await period.getByText("Annual", { exact: true }).click();
    await expect(page.getByTestId("upgrade-plan-basic")).toContainText(
      "$120 / yr",
    );
    await expectDocumentFitsViewport(page);
    await period.getByText("Monthly", { exact: true }).click();
    await expect(
      page.getByText(
        /^One subscription covers everyone in a server you manage\.$/,
      ),
    ).toBeVisible();
    await expect(page.getByText(/running for communities on Free/)).toHaveCount(
      0,
    );
    const cards = await page
      .getByTestId("upgrade-plans")
      .locator(".mantine-Paper-root")
      .evaluateAll((elements) =>
        elements.map((element) => {
          const { y, width, height } = element.getBoundingClientRect();
          return { y, width, height };
        }),
      );
    expect(cards).toHaveLength(3);
    expect(
      Math.max(...cards.map((c) => c.width)) -
        Math.min(...cards.map((c) => c.width)),
    ).toBeLessThan(2);
    if (width < 1200) {
      expect(cards[1].y).toBeGreaterThanOrEqual(cards[0].y + cards[0].height);
      expect(cards[2].y).toBeGreaterThanOrEqual(cards[1].y + cards[1].height);
    } else
      expect(
        Math.max(...cards.map((c) => c.y)) - Math.min(...cards.map((c) => c.y)),
      ).toBeLessThan(2);
    const bullets = await page
      .getByTestId("upgrade-plan-free")
      .getByRole("listitem")
      .evaluateAll((items) =>
        items.map((item) => {
          const { top, bottom } = item.getBoundingClientRect();
          return { top, bottom };
        }),
      );
    for (let i = 1; i < bullets.length; i++)
      expect(bullets[i].top).toBeGreaterThanOrEqual(bullets[i - 1].bottom);
    await expectDocumentFitsViewport(page);
    if (width <= 768) {
      const menu = page.getByRole("button", { name: "Open account menu" });
      await expect(menu).toBeVisible();
      const box = await menu.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      await menu.click();
      await expect(
        page.getByRole("menuitem", { name: "Switch account" }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
    }
    await expectDocumentScrolls(page);
  });
}

for (const width of [390, 1280]) {
  test(`Home retries unavailable offer pricing at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const options: { status: "unavailable" | "inactive" } = {
      status: "unavailable",
    };
    await useIntroBilling(page, options);
    await page.goto("/#plans");
    await expect(page.getByTestId("home-cta-pro")).toBeEnabled();
    await expect(page.getByTestId("home-cta-basic")).toBeDisabled();
    options.status = "inactive";
    await page
      .getByRole("button", { name: "Retry Basic offer", exact: true })
      .click();
    await expect(page.getByTestId("home-cta-basic")).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Retry Basic offer", exact: true }),
    ).toHaveCount(0);
  });
}
