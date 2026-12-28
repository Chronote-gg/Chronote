import type { Page } from "@playwright/test";
import { defaultParseSearch } from "@tanstack/react-router";
import { useFreeBilling, useIntroBilling } from "./billingMocks";
import { expect, test } from "./fixtures";
import { mockGuilds } from "./mockData";
import {
  checkoutRejection,
  checkoutSuccess,
  holdCheckout,
  recordRejectedCheckouts,
} from "./billingCheckoutMocks";

async function switchBillingServer(page: Page) {
  await page.evaluate(
    (path) => window.history.pushState(null, "", path),
    `/portal/server/${mockGuilds.chronote.id}/billing`,
  );
  await expect(
    page.getByText(`Server: ${mockGuilds.chronote.name}`, { exact: true }),
  ).toBeVisible();
}

test("retry intent follows browser Back after a failed Annual purchase", async ({
  page,
}) => {
  const reads = { billing: 0, pricing: 0 };
  page.on("request", (request) => {
    if (request.url().includes("billing.me")) reads.billing++;
    if (request.url().includes("pricing.plans")) reads.pricing++;
  });
  await useIntroBilling(page);
  await page.route("**/trpc/billing.checkout*", (route) =>
    route.fulfill(checkoutRejection("Controlled failed checkout")),
  );
  await page.goto(`/upgrade/select-server?serverId=${mockGuilds.ddm.id}`);
  await page
    .getByTestId("upgrade-billing-period")
    .getByText("Annual", { exact: true })
    .click();
  await page.getByRole("button", { name: "Continue with Basic" }).click();
  await expect(
    page.getByRole("button", { name: "Retry checkout" }),
  ).toBeEnabled();
  const priorReads = { ...reads };
  await page.goBack();
  await expect(page.getByRole("radio", { name: "Monthly" })).toBeChecked();
  await expect(page.getByTestId("basic-intro-terms")).toContainText("$6/month");
  await expect(page.getByTestId("upgrade-plan-basic")).not.toContainText("$60");
  await expect(
    page.getByRole("button", { name: "Retry checkout" }),
  ).toHaveCount(0);
  await expect.poll(() => reads.billing).toBeGreaterThan(priorReads.billing);
  await expect.poll(() => reads.pricing).toBeGreaterThan(priorReads.pricing);
  await expect(
    page.getByRole("button", { name: "Continue with Basic" }),
  ).toBeEnabled();
});

test("retry intent cannot follow a failed Billing request to another server", async ({
  page,
}) => {
  await useIntroBilling(page);
  const requests = await recordRejectedCheckouts(
    page,
    "Controlled failed checkout",
  );
  await page.goto(`/portal/server/${mockGuilds.ddm.id}/billing`);
  await page.getByRole("button", { name: "Upgrade to Basic" }).click();
  await expect(
    page.getByRole("button", { name: "Retry checkout" }),
  ).toBeEnabled();
  await switchBillingServer(page);
  await expect(
    page.getByRole("button", { name: "Retry checkout" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Upgrade to Basic" }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]).toMatchObject({
    "0": { serverId: mockGuilds.chronote.id },
  });
});

for (const outcome of ["success", "error"] as const) {
  test(`late checkout ${outcome} cannot redirect or notify a different Back intent`, async ({
    page,
  }) => {
    await useIntroBilling(page);
    const { requestCount, release } = await holdCheckout(
      page,
      outcome === "success"
        ? checkoutSuccess(
            `/upgrade/success?serverId=${mockGuilds.ddm.id}&interval=year`,
          )
        : checkoutRejection("Controlled late error"),
    );
    await page.goto(`/upgrade/select-server?serverId=${mockGuilds.ddm.id}`);
    await expect(
      page.getByRole("button", { name: "Continue with Basic" }),
    ).toBeEnabled();
    await page
      .getByTestId("upgrade-billing-period")
      .getByText("Annual", { exact: true })
      .click();
    await page.getByRole("button", { name: "Continue with Basic" }).click();
    await expect.poll(requestCount).toBeGreaterThan(0);
    await page.goBack();
    await expect(page.getByRole("radio", { name: "Monthly" })).toBeChecked();
    release();
    await expect(
      page.getByRole("button", { name: "Continue with Basic" }),
    ).toBeEnabled();
    await expect(page).toHaveURL(
      new RegExp(`/upgrade/select-server\\?serverId=${mockGuilds.ddm.id}$`),
    );
    await expect(
      page.getByRole("button", { name: "Retry checkout" }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Controlled late error", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByTestId("basic-intro-terms")).toContainText(
      "$6/month",
    );
  });
}

test("late Billing checkout cannot redirect the newly selected server", async ({
  page,
}) => {
  await useIntroBilling(page);
  const { requestCount, release } = await holdCheckout(
    page,
    checkoutSuccess(`/portal/server/${mockGuilds.ddm.id}/billing?outdated=1`),
  );
  await page.goto(`/portal/server/${mockGuilds.ddm.id}/billing`);
  await page.getByRole("button", { name: "Upgrade to Basic" }).click();
  await expect.poll(requestCount).toBeGreaterThan(0);
  await switchBillingServer(page);
  release();
  await expect(
    page.getByRole("button", { name: "Upgrade to Basic" }),
  ).toBeEnabled();
  await expect(page).toHaveURL(
    new RegExp(`/portal/server/${mockGuilds.chronote.id}/billing$`),
  );
  await expect(
    page.getByRole("button", { name: "Retry checkout" }),
  ).toHaveCount(0);
});

test("purchase billing selector defaults monthly and changes totals in both directions", async ({
  page,
}) => {
  await useFreeBilling(page);
  await page.goto(
    `/upgrade/select-server?serverId=${mockGuilds.ddm.id}&promo=SAVE20&source=discord_limit&limitType=weekly_recording&limitSurface=manual_start`,
  );
  const period = page.getByRole("radiogroup", { name: "Billing period" });
  await expect(period.getByRole("radio", { name: "Monthly" })).toBeChecked();
  await expect(period.getByText("Annual", { exact: true })).toBeVisible();
  await period.getByText("Annual", { exact: true }).click();
  await expect(page.getByTestId("upgrade-plan-basic")).toContainText(
    "$120 / yr",
  );
  await expect(page.getByTestId("upgrade-plan-basic")).toContainText(
    "Billed yearly",
  );
  let search = defaultParseSearch(new URL(page.url()).search);
  expect(search).toMatchObject({
    serverId: mockGuilds.ddm.id,
    promo: "SAVE20",
    source: "discord_limit",
    limitType: "weekly_recording",
    limitSurface: "manual_start",
    interval: "year",
  });
  await period.getByText("Monthly", { exact: true }).click();
  await expect(page.getByTestId("upgrade-plan-basic")).toContainText(
    "$12 / mo",
  );
  search = defaultParseSearch(new URL(page.url()).search);
  expect(search.interval).toBe("month");
});

test("checkout return preserves the full Discord server ID and billing destination", async ({
  page,
}) => {
  await page.goto(
    `/upgrade/success?serverId=${mockGuilds.ddm.id}&plan=basic&interval=month`,
  );
  await expect(
    page.getByText(`For ${mockGuilds.ddm.name}, billed monthly.`),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: `Open ${mockGuilds.ddm.name}`,
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Manage billing", exact: true })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/portal/server/${mockGuilds.ddm.id}/billing$`),
  );
});

for (const tier of ["basic", "pro"] as const) {
  test(`purchase submits ${tier} directly and preserves annual promotion intent`, async ({
    page,
  }) => {
    await useFreeBilling(page);
    let submitted: unknown;
    await page.route("**/trpc/billing.checkout*", async (route) => {
      submitted = route.request().postDataJSON();
      await route.fulfill(
        checkoutSuccess(
          `/upgrade/success?serverId=${mockGuilds.ddm.id}&plan=${tier}&interval=year`,
        ),
      );
    });
    await page.goto(
      `/upgrade/select-server?serverId=${mockGuilds.ddm.id}&plan=${tier === "basic" ? "pro" : "basic"}&interval=year&promo=SAVE20&canceled=true&source=discord_limit&limitType=weekly_recording&limitSurface=manual_start`,
    );
    const action = page.getByRole("button", {
      name: `Continue with ${tier === "basic" ? "Basic" : "Pro"}`,
    });
    await expect(action).toBeEnabled();
    await action.click();
    await expect(page).toHaveURL(/\/upgrade\/success/);
    expect(submitted).toEqual({
      "0": {
        serverId: mockGuilds.ddm.id,
        tier,
        interval: "year",
        promotionCode: "SAVE20",
        savedPromotionCode: "SAVE20",
        expectedOffer: "none",
        offerChoice: "automatic",
        source: "discord_limit",
        limitType: "weekly_recording",
        limitSurface: "manual_start",
      },
    });
  });
}

test("indexable purchase route keeps checkout pending during search updates", async ({
  page,
}) => {
  await useFreeBilling(page);
  const { requestCount, release } = await holdCheckout(
    page,
    checkoutSuccess(
      `/upgrade/success?serverId=${mockGuilds.ddm.id}&plan=basic&interval=month`,
    ),
  );
  await page.goto(`/upgrade?serverId=${mockGuilds.ddm.id}&plan=pro`);
  const basic = page.getByRole("button", { name: "Continue with Basic" });
  await expect(basic).toBeEnabled();
  try {
    await basic.click();
    await expect.poll(requestCount).toBe(1);
    await expect
      .poll(() => defaultParseSearch(new URL(page.url()).search).plan)
      .toBe("basic");
    expect(new URL(page.url()).pathname).toBe("/upgrade");
    await expect(basic).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Continue with Pro" }),
    ).toBeDisabled();
  } finally {
    release();
  }
  await expect(page).toHaveURL(/\/upgrade\/success/);
  expect(requestCount()).toBe(1);
});

for (const interval of ["month", "year"] as const) {
  test(`basic intro ${interval} checkout preserves offer, explicit choice, pending guard and frozen retry`, async ({
    page,
  }) => {
    await useIntroBilling(page);
    const requests = await recordRejectedCheckouts(
      page,
      "Checkout terms changed. Refresh offers before continuing.",
    );
    await page.goto(
      `/upgrade/select-server?serverId=${mockGuilds.ddm.id}&interval=${interval}&promo=SAVE20&source=discord_limit&limitType=weekly_recording&limitSurface=manual_start`,
    );
    await expect(page.getByTestId("basic-intro-terms")).toContainText(
      interval === "month"
        ? "$6/month for your first 3 months, then $10/month"
        : "$60 for your first year, then $100/year",
    );
    await page.getByRole("button", { name: "Continue with Basic" }).click();
    await expect(
      page.getByRole("button", { name: "Retry checkout" }),
    ).toBeEnabled();
    expect(requests[0]).toMatchObject({
      "0": {
        expectedOffer:
          interval === "month" ? "basic_intro_v1" : "basic_annual_intro_v1",
        offerChoice: "automatic",
        savedPromotionCode: "SAVE20",
        interval,
        source: "discord_limit",
        limitType: "weekly_recording",
        limitSurface: "manual_start",
      },
    });
    expect(requests[0]).not.toMatchObject({ "0": { promotionCode: "SAVE20" } });
    await expect(page.getByRole("radio", { name: "Annual" })).toBeDisabled();
    await page.getByRole("button", { name: "Retry checkout" }).click();
    await expect.poll(() => requests.length).toBe(2);
    expect(requests[1]).toEqual(requests[0]);
    await page.getByRole("button", { name: "Refresh offers" }).click();
    await expect(
      page.getByRole("button", { name: "Continue with Basic" }),
    ).toBeEnabled();
    await page
      .getByRole("radio", { name: "Use my promotion code instead" })
      .click();
    await page.getByRole("button", { name: "Continue with Basic" }).click();
    await expect.poll(() => requests.length).toBe(3);
    expect(requests[2]).toMatchObject({
      "0": {
        expectedOffer: "none",
        offerChoice: "promotion",
        promotionCode: "SAVE20",
      },
    });
  });
}

test("basic intro unavailable quotes block signup and legacy billing stays management-only", async ({
  page,
}) => {
  await useIntroBilling(page, { status: "unavailable" });
  await page.goto(`/upgrade/select-server?serverId=${mockGuilds.ddm.id}`);
  await expect(
    page.getByRole("button", { name: "Continue with Basic" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Refresh offers" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Continue with Pro" }),
  ).toBeEnabled();
});

test("purchase recovers unavailable server without dropping intent", async ({
  page,
}) => {
  await useFreeBilling(page);
  await page.goto(
    "/upgrade?serverId=unavailable&plan=pro&interval=year&promo=SAVE20&canceled=true&source=discord_limit&limitType=weekly_recording&limitSurface=auto_start",
  );
  expect(new URL(page.url()).pathname).toBe("/upgrade");
  await expect(page.getByText("That server is unavailable")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Continue with Pro" }),
  ).toBeDisabled();
  await page
    .getByTestId("upgrade-server-card")
    .filter({ hasText: mockGuilds.ddm.name })
    .getByRole("button", { name: "Select server" })
    .click();
  await expect(
    page.getByRole("button", { name: "Continue with Pro" }),
  ).toBeEnabled();
  const search = defaultParseSearch(new URL(page.url()).search);
  expect(search).toMatchObject({
    serverId: mockGuilds.ddm.id,
    plan: "pro",
    interval: "year",
    promo: "SAVE20",
    canceled: true,
    source: "discord_limit",
    limitType: "weekly_recording",
    limitSurface: "auto_start",
  });
});

test("homepage plan link reaches the same comparison without auto-checkout", async ({
  page,
}) => {
  await useFreeBilling(page);
  await page.goto("/#plans");
  await page.getByRole("link", { name: "See pricing" }).click();
  await expect(page).toHaveURL(/\/upgrade\?source=homepage_pricing$/);
  await expect(page.getByTestId("upgrade-plan-free")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Continue with Pro" }),
  ).toBeDisabled();
});
