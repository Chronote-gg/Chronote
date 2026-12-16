import { renewalGraceFixture } from "../../src/frontend/pages/renewalGraceFixtures";
import {
  useFreeBilling,
  useIntroBilling,
  useRenewalGrace,
} from "./billingMocks";
import {
  annualSubscriber,
  monthlySubscriber,
} from "../../src/frontend/pages/basicIntroFixtures";
import { expect, test } from "./fixtures";
import { mockBilling, mockGuilds } from "./mockData";
import type { Locator, Page } from "@playwright/test";
import { recordRejectedCheckouts } from "./billingCheckoutMocks";
import { expectDocumentFitsViewport } from "./documentLayout";

test("Free access is separate from a canceled paid subscription", async ({
  page,
}) => {
  await useFreeBilling(page, { terminalStatus: "canceled" });
  await page.goto(`/portal/server/${mockGuilds.ddm.id}/billing`);
  const currentPlan = page.getByTestId("billing-current-plan");
  await expect(currentPlan).toContainText("Free");
  await expect(currentPlan).not.toContainText("Canceled");
  await expect(currentPlan).not.toContainText("No subscription needed");
  await expect(currentPlan).toContainText("45m / 4h");
  await expect(
    page.getByRole("button", { name: "Get Basic again" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Upgrade to Pro" }),
  ).toBeEnabled();
  const history = page.getByTestId("billing-payment-history");
  await history.getByRole("button", { name: "Payment history" }).click();
  await expect(history).toContainText("Previous subscription: Canceled");
  await expect(
    history.getByRole("button", { name: "View invoices and receipts" }),
  ).toBeEnabled();
});

const historyEntries = [
  {
    name: "billing",
    path: (id: string) => `/portal/server/${id}/billing`,
    basic: "Get Basic again",
    pro: "Upgrade to Pro",
  },
  {
    name: "direct acquisition",
    path: (id: string) => `/upgrade/select-server?serverId=${id}`,
    basic: "Continue with Basic",
    pro: "Continue with Pro",
  },
];
for (const terminalStatus of ["canceled", "incomplete_expired"] as const) {
  for (const entry of historyEntries) {
    for (const tier of ["basic", "pro"] as const) {
      test(`${terminalStatus} ${entry.name} history submits a ${tier} repurchase request`, async ({
        page,
      }) => {
        await useFreeBilling(page, { terminalStatus });
        const requests = await recordRejectedCheckouts(
          page,
          "Controlled provider rejection",
        );
        await page.goto(entry.path(mockGuilds.ddm.id));
        const action = page.getByRole("button", {
          name: tier === "basic" ? entry.basic : entry.pro,
        });
        await expect(action).toBeEnabled();
        await action.click();
        await expect.poll(() => requests.length).toBe(1);
        expect(requests[0]).toMatchObject({
          "0": {
            serverId: mockGuilds.ddm.id,
            tier,
            interval: "month",
            expectedOffer: "none",
          },
        });
        if (entry.name === "billing") {
          await expect(page.getByTestId("billing-current-plan")).toContainText(
            "Free",
          );
          const history = page.getByTestId("billing-payment-history");
          await history
            .getByRole("button", { name: "Payment history" })
            .click();
          await expect(history).toContainText(
            terminalStatus === "canceled"
              ? "Previous subscription: Canceled"
              : "Previous subscription: Expired",
          );
          await expect(history).not.toContainText("paid");
        }
        await expect(
          page.getByRole("button", { name: "Retry checkout" }),
        ).toBeVisible();
      });
    }
  }
}

for (const terminalStatus of ["canceled", "incomplete_expired"] as const) {
  for (const entry of historyEntries) {
    for (const grantTier of ["basic", "pro"] as const) {
      test(`${terminalStatus} ${entry.name} complimentary ${grantTier} starts a paid subscription`, async ({
        page,
      }) => {
        await useFreeBilling(page, { terminalStatus, grantTier });
        const requests = await recordRejectedCheckouts(
          page,
          "Controlled provider rejection",
        );
        await page.goto(entry.path(mockGuilds.ddm.id));
        const title = grantTier === "basic" ? "Basic" : "Pro";
        const name =
          entry.name === "billing"
            ? `Start paying for ${title}`
            : `Continue with ${title}`;
        const action = page.getByRole("button", { name, exact: true });
        await expect(action).toBeEnabled();
        if (entry.name === "billing")
          await expect(page.getByTestId("billing-current-plan")).toContainText(
            title,
          );
        await action.click();
        await expect.poll(() => requests.length).toBe(1);
        expect(requests[0]).toMatchObject({
          "0": {
            serverId: mockGuilds.ddm.id,
            tier: grantTier,
            interval: "month",
            expectedOffer: "none",
          },
        });
      });
    }
  }
}

async function expectReadableText(locator: Locator) {
  const ratios = await locator.evaluateAll((elements) =>
    elements.map((element) => {
      const channels = (color: string) => color.match(/[\d.]+/g)!.map(Number);
      const luminance = (values: number[]) =>
        values
          .slice(0, 3)
          .map((value) => value / 255)
          .map((value) =>
            value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
          )
          .reduce(
            (total, value, index) =>
              total + value * [0.2126, 0.7152, 0.0722][index],
            0,
          );
      const layers: number[][] = [];
      for (
        let parent: Element | null = element;
        parent;
        parent = parent.parentElement
      )
        layers.push(channels(getComputedStyle(parent).backgroundColor));
      let background = [255, 255, 255];
      for (const layer of layers.reverse()) {
        const alpha = layer[3] ?? 1;
        background = background.map(
          (value, index) => layer[index] * alpha + value * (1 - alpha),
        );
      }
      const foreground = luminance(channels(getComputedStyle(element).color));
      const behind = luminance(background);
      return (
        (Math.max(foreground, behind) + 0.05) /
        (Math.min(foreground, behind) + 0.05)
      );
    }),
  );
  expect(ratios.length).toBeGreaterThan(0);
  for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5);
}

test("management-only Upgrade has no unused promotion entry", async ({
  page,
}) => {
  await useIntroBilling(page, {
    status: "ineligible",
    details: annualSubscriber,
  });
  await page.goto(
    `/upgrade/select-server?serverId=${mockGuilds.ddm.id}&promo=SAVE20`,
  );
  await expect(
    page.getByRole("button", { name: "Manage billing" }),
  ).toBeEnabled();
  await expect(page.getByLabel("Promo code")).toHaveCount(0);
  await expect(page.getByTestId("intro-promotion-choice")).toHaveCount(0);
});

async function expectAnnualPaymentHistory(page: Page) {
  await page.goto(`/portal/server/${mockGuilds.ddm.id}/billing`);
  await page
    .getByRole("button", { name: "Payment history", exact: true })
    .click();
  await expect(page.getByTestId("billing-payment-history")).toContainText(
    "$64.20 paid",
  );
}

for (const scheme of ["light", "dark"] as const) {
  test(`offer and annual payment disclosures have accessible contrast in ${scheme}`, async ({
    page,
  }) => {
    await page.addInitScript(
      (value) => localStorage.setItem("mantine-color-scheme-value", value),
      scheme,
    );
    await useIntroBilling(page);
    await page.goto(`/upgrade/select-server?serverId=${mockGuilds.ddm.id}`);
    await expect(page.locator("html")).toHaveAttribute(
      "data-mantine-color-scheme",
      scheme,
    );
    await expect(page.getByTestId("basic-intro-terms")).toBeVisible();
    await expectReadableText(
      page.getByTestId("basic-intro-terms").locator("p"),
    );
    await expectReadableText(
      page.getByTestId("basic-intro-discount").getByLabel("Regular price"),
    );
    await expectReadableText(
      page.getByTestId("basic-intro-discount").getByText("40% off"),
    );
    await page.unroute("**/trpc/**");
    await useIntroBilling(page, {
      status: "ineligible",
      details: annualSubscriber,
    });
    await expectAnnualPaymentHistory(page);
    await expectReadableText(
      page.getByTestId("billing-payment-history").locator("p"),
    );
  });
}

test("billing page shows current plan states (mock)", async ({
  page,
  serverSelectPage,
  nav,
  billingPage,
}) => {
  await serverSelectPage.goto();
  await serverSelectPage.openServerByName(mockGuilds.ddm.name);

  await nav.goToBilling();
  await expect(billingPage.root()).toBeVisible();
  await billingPage.waitForLoaded();
  await expect(billingPage.currentPlan()).toContainText(
    mockBilling.paidTierLabel,
  );
  // FORCE_TIER is complimentary local access, with no payer or Stripe pointer.
  await expect(
    page.getByRole("button", { name: "Manage billing", exact: true }),
  ).toHaveCount(0);
  await billingPage.expandPlans();
  await billingPage
    .intervalToggle()
    .getByText(/annual/i)
    .click();
  await expect(billingPage.plans()).toContainText("/ yr");

  await serverSelectPage.goto();
  await serverSelectPage.openServerByName(mockGuilds.chronote.name);
  await nav.goToBilling();
  await billingPage.waitForLoaded();
  await expect(billingPage.currentPlan()).toContainText(
    mockBilling.freeTierLabel,
  );
});

test("basic intro Billing uses actual taxed annual invoice without account-wide warning", async ({
  page,
}) => {
  await useIntroBilling(page, {
    status: "ineligible",
    details: {
      ...annualSubscriber,
      planChangesRestricted: true,
      planChangeRestrictionEndsAt: null,
    },
  });
  await expectAnnualPaymentHistory(page);
  await expect(page.getByTestId("billing-current-plan")).toContainText(
    "$100/year before tax",
  );
  await expect(
    page.getByText("Account-wide plan changes are temporarily restricted"),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Manage billing" }),
  ).toBeEnabled();
  await expect(page.getByLabel("Promo code")).toHaveCount(0);
});
test("basic intro Billing shows actual monthly discount and cancellation", async ({
  page,
}) => {
  await useIntroBilling(page, {
    status: "ineligible",
    details: { ...monthlySubscriber, cancelAtPeriodEnd: true },
    cancellationAt: monthlySubscriber.renewalAt,
    nextBillingDate: monthlySubscriber.renewalAt,
  });
  await page.goto(`/portal/server/${mockGuilds.ddm.id}/billing`);
  const current = page.getByTestId("billing-current-plan");
  await expect(current).toContainText("$6/month before tax");
  await expect(current).toContainText("Your Basic plan ends");
  await expect(current).toContainText("Renewal off");
  await expect(current).not.toContainText("next billing");
});

test("scheduled cancellation remains visible when price details are unavailable", async ({
  page,
}) => {
  const cancellationAt = "2026-11-12T12:00:00.000Z";
  await useIntroBilling(page, {
    status: "ineligible",
    details: { status: "unavailable" },
    cancellationAt,
    nextBillingDate: cancellationAt,
  });
  await page.goto(`/portal/server/${mockGuilds.ddm.id}/billing`);
  const current = page.getByTestId("billing-current-plan");
  await expect(current).toContainText(
    "Your Basic plan ends November 12, 2026.",
  );
  await expect(current).not.toContainText("next billing");
  await expect(
    page.getByRole("button", { name: "Manage billing" }),
  ).toBeEnabled();
});

for (const width of [390, 1280]) {
  test(`renewal grace confirms cancellation and allows repurchase at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const options = {
      view: renewalGraceFixture({ priorTier: "pro", scheduledChange: true }),
    };
    await useRenewalGrace(page, options);
    await page.goto(`/portal/server/${mockGuilds.ddm.id}/billing`);
    const notice = page.getByTestId("billing-renewal-grace");
    await expect(notice).toContainText("scheduled change to Basic");
    await expect(notice).toContainText("keep using Pro until");
    await expect(
      notice.getByRole("link", { name: "Retry payment" }),
    ).toHaveAttribute("href", options.view.paymentUrl!);
    await expect(page.getByTestId("billing-current-plan")).not.toContainText(
      "Check status",
    );
    await notice.getByRole("button", { name: "Cancel renewal" }).click();
    const dialog = page.getByRole("dialog", { name: "Cancel this renewal?" });
    await expect(dialog).toContainText("unpaid plan charge will be removed");
    await expect(dialog).toContainText("Other charges stay payable");
    await dialog.getByRole("button", { name: "Cancel renewal" }).click();
    await expect(notice).toContainText("Renewal canceled");
    await expect(notice).toContainText("keep using Pro until");
    await expect(
      page.getByRole("button", { name: "Get Basic again" }),
    ).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Get Pro again" }),
    ).toBeEnabled();
    if (width === 390) {
      const cards = await page
        .locator('[data-testid^="billing-plan-"]')
        .evaluateAll((elements) =>
          elements.map((element) => {
            const rect = element.getBoundingClientRect();
            return { top: rect.top, bottom: rect.bottom };
          }),
        );
      expect(cards).toHaveLength(3);
      expect(cards[1].top).toBeGreaterThanOrEqual(cards[0].bottom);
      expect(cards[2].top).toBeGreaterThanOrEqual(cards[1].bottom);
      const scroll = await page.getByRole("main").evaluate((element) => {
        element.scrollTop = 0;
        const canScroll = element.scrollHeight > element.clientHeight;
        element.scrollTop = 200;
        return { canScroll, top: element.scrollTop };
      });
      expect(scroll.canScroll).toBe(true);
      expect(scroll.top).toBeGreaterThan(0);
      await expectDocumentFitsViewport(page);
    }
  });
}
test("renewal grace removes payment actions at the exact deadline", async ({
  page,
}) => {
  const view = renewalGraceFixture();
  const deadline = Date.parse(view.endsAt!);
  await page.clock.install({ time: new Date(deadline - 60_000) });
  await useRenewalGrace(page, { view });
  await page.goto(`/portal/server/${mockGuilds.ddm.id}/billing`);
  const notice = page.getByTestId("billing-renewal-grace");
  await expect(
    notice.getByRole("link", { name: "Retry payment" }),
  ).toBeVisible();
  await page.clock.pauseAt(new Date(deadline - 1000));
  await expect(
    notice.getByRole("link", { name: "Retry payment" }),
  ).toBeVisible();
  await page.clock.runFor(999);
  await expect(
    notice.getByRole("link", { name: "Retry payment" }),
  ).toBeVisible();
  await page.clock.runFor(1);
  await expect(notice.getByRole("link", { name: "Retry payment" })).toHaveCount(
    0,
  );
  await expect(notice).toContainText("Your server is now on Free");
});
