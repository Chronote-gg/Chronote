import { useFreeBilling } from "./billingMocks";
import {
  introPlans,
  monthlyIntroOffer,
  annualIntroOffer,
} from "../../src/frontend/pages/basicIntroFixtures";
import { mockFirstMeetingRequests } from "./firstMeetingMocks";
import { expect, test } from "./fixtures";
import { mockGuilds } from "./mockData";
import {
  expectDocumentFitsViewport,
  expectDocumentScrolls,
} from "./documentLayout";

for (const width of [320, 390, 768, 1280]) {
  test(`Home explains recording limits and links straight to pricing at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const requests: string[] = [];
    page.on("request", (request) => {
      if (/pricing\.plans|billing\.(me|checkout)/.test(request.url()))
        requests.push(request.url());
    });
    await mockFirstMeetingRequests(page, {
      "auth.me": () => null,
      "pricing.plans": () => ({
        plans: introPlans,
        introOffer: monthlyIntroOffer,
        annualIntroOffer,
      }),
    });
    await page.goto("/#plans");
    const summary = page.getByRole("region", { name: "Plans" });
    await expect(summary).toBeInViewport({ ratio: 1 });
    await expect(summary).toContainText("Record up to 4 hours per meeting");
    for (const [tier, weekly] of [
      ["Basic", "20 hours a week"],
      ["Pro", "No weekly limit"],
    ]) {
      const row = summary.locator("dl > div").filter({ hasText: tier });
      await expect(row.getByRole("definition")).toHaveText(weekly);
    }
    await expect(page.getByTestId("home-hero")).toContainText(
      "Free · 90 minutes per meeting · 4 hours a week",
    );
    const pricing = page.getByRole("link", { name: "Pricing", exact: true });
    await expect(pricing).toBeVisible();
    const logo = await page.getByTestId("site-logo").boundingBox();
    expect(logo!.x + logo!.width).toBeLessThan(
      (await pricing.boundingBox())!.x,
    );
    await expect(pricing).toHaveAttribute(
      "href",
      "/upgrade?source=homepage_pricing",
    );
    await expectDocumentFitsViewport(page);
    await expectDocumentScrolls(page);
    expect(requests).toEqual([]);
    const link =
      width === 320
        ? pricing
        : summary.getByRole("link", { name: "See pricing" });
    await link.click();
    await expect(page).toHaveURL(/\/upgrade\?source=homepage_pricing$/);
    const basic = page.getByTestId("upgrade-plan-basic");
    const pro = page.getByTestId("upgrade-plan-pro");
    const period = page.getByTestId("upgrade-billing-period");
    await expect(basic).toContainText("$6 / mo");
    await expect(pro).toContainText("$24 / mo");
    await expect(basic).toContainText("Live voice mode");
    await expect(pro).toContainText("Live voice mode");
    await expect(page.getByTestId("upgrade-plan-free")).not.toContainText(
      "Live voice mode",
    );
    await expect(period).toBeInViewport();
    await expect(page.getByTestId("basic-intro-terms")).toContainText(
      "$6/month for your first 3 months",
    );
    await period.getByText("Annual", { exact: true }).click();
    await expect(basic).toContainText("$60 / yr");
    await expect(pro).toContainText("$240 / yr");
    await expect(page.getByTestId("basic-intro-terms")).toContainText(
      "$60 for your first year",
    );
    await expectDocumentFitsViewport(page);
    expect(requests.some((url) => url.includes("billing."))).toBe(false);
    await page.route("**/auth/discord?**", (route) =>
      route.fulfill({ contentType: "text/html", body: "Sign-in fixture" }),
    );
    await basic.getByRole("button", { name: "Continue with Basic" }).click();
    await page.waitForURL("**/auth/discord?**");
    const redirect = new URL(new URL(page.url()).searchParams.get("redirect")!);
    expect(redirect.searchParams.get("source")).toBe("homepage_pricing");
    expect(redirect.searchParams.get("interval")).toBe("year");
    expect(redirect.searchParams.get("plan")).toBe("basic");
  });
}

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
  test(`public pricing retries an unavailable Basic offer at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    let status = "unavailable";
    await mockFirstMeetingRequests(page, {
      "auth.me": () => null,
      "pricing.plans": () => ({ plans: introPlans, introOffer: { status } }),
    });
    await page.goto("/upgrade?source=homepage_pricing");
    const basic = page.getByRole("button", { name: "Continue with Basic" });
    await expect(
      page.getByRole("button", { name: "Continue with Pro" }),
    ).toBeEnabled();
    await expect(basic).toBeDisabled();
    status = "inactive";
    const retry = page.getByRole("button", { name: "Refresh offers" });
    await retry.click();
    await expect(basic).toBeEnabled();
    await expect(retry).toHaveCount(0);
  });
}
