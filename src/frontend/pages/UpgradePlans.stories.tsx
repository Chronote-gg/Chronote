import type { Meta, StoryObj } from "@storybook/react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { monthlySubscriber, annualSubscriber } from "./basicIntroFixtures";
import { UpgradePreview } from "../storybook/UpgradePreview";

export default {
  title: "Pages/UpgradePlans",
  tags: ["upgrade-plans"],
  component: UpgradePreview,
} satisfies Meta<typeof UpgradePreview>;

type Story = StoryObj<typeof UpgradePreview>;

async function waitForBasicCheckout(canvas: ReturnType<typeof within>) {
  await waitFor(() =>
    expect(
      canvas.getByRole("button", { name: "Continue with Basic" }),
    ).toBeEnabled(),
  );
}

export const PromoPrivacy: Story = {
  args: { path: "/promo/SAVE20" },
  play: async ({ canvasElement }) => {
    const code = await within(canvasElement).findByText("SAVE20");
    await expect(code).toHaveClass("ph-no-capture", "ph-mask");
  },
};
export const NewBuyer: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitForBasicCheckout(canvas);
    await expect(canvas.queryByText(/Best value/i)).toBeNull();
    await expect(canvas.getByRole("radio", { name: "Monthly" })).toBeChecked();
    await expect(canvas.queryByText(/months free/)).toBeNull();
  },
};
export const NewBuyerLight: Story = {
  ...NewBuyer,
  args: { colorScheme: "light" },
};
export const SignedOutUpgradeLink: Story = {
  args: {
    signedIn: false,
    path: "/upgrade/select-server?serverId=example&plan=basic",
  },
  play: async ({ canvasElement }) => {
    const connect = await within(canvasElement).findByRole("link", {
      name: "Connect Discord",
    });
    await expect(connect).toBeVisible();
    const redirect = new URL(
      connect.getAttribute("href")!,
      window.location.origin,
    ).searchParams.get("redirect");
    const returnUrl = new URL(redirect!);
    await expect(returnUrl.pathname).toBe("/upgrade/select-server");
    await expect(returnUrl.searchParams.get("serverId")).toBe("example");
    await expect(returnUrl.searchParams.get("plan")).toBe("basic");
  },
};
export const UnavailableServerUpgradeLink: Story = {
  args: { path: "/upgrade/select-server?serverId=unavailable&plan=basic" },
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByRole("button", {
        name: "Select server",
      }),
    ).toBeVisible();
  },
};
export const NewBuyerNarrow: Story = {
  play: async ({ canvasElement }) => {
    const button = await within(canvasElement).findByRole("button", {
      name: "Continue with Basic",
    });
    // Exercise the mobile-sized CTA without pretending a narrow container
    // changes viewport-based grid breakpoints.
    button.style.width = "250px";
    const label = button.querySelector(".mantine-Button-label")!;
    await expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
  },
};
export const ExplicitProAnnual: Story = {
  args: {
    path: "/upgrade/select-server?serverId=example&plan=pro&interval=year&promo=SAVE20",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("$100 / yr")).toBeVisible();
    await expect(canvas.getAllByText("Billed yearly")[0]).toBeVisible();
    await userEvent.click(canvas.getByRole("radio", { name: "Monthly" }));
    await expect(await canvas.findByText("$10 / mo")).toBeVisible();
    await userEvent.click(canvas.getByRole("radio", { name: /Annual/ }));
    await expect(await canvas.findByText("$100 / yr")).toBeVisible();
  },
};
export const ExistingBasic: Story = { args: { tier: "basic" } };
export const ExistingPro: Story = { args: { tier: "pro" } };
export const Complimentary: Story = {
  tags: ["billing-comp-pricing"],
  args: { tier: "basic", billingSource: "manual_comp" },
};

export const BillingUnavailable: Story = { args: { errorFor: "billing.me" } };
export const PricingUnavailable: Story = {
  args: { errorFor: "pricing.plans" },
};
export const DiscoveryUnavailable: Story = {
  args: { errorFor: "servers.listEligible" },
};
export const Landing: Story = { args: { path: "/upgrade" } };

export const WeeklyLimit: Story = {
  args: {
    path: "/upgrade/select-server?serverId=example&plan=basic&source=discord_limit&limitType=weekly_recording&limitSurface=manual_start",
  },
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByText(
        "Compare weekly recording time for this server.",
      ),
    ).toBeVisible();
  },
};
export const DurationLimitSignedOut: Story = {
  args: {
    signedIn: false,
    path: "/upgrade/select-server?serverId=example&plan=basic&source=discord_limit&limitType=meeting_duration&limitSurface=duration_stop",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByText(
        "Free allows 90 minutes per meeting. Basic and Pro allow up to 4 hours.",
      ),
    ).toBeVisible();
    const href = canvas
      .getByRole("link", { name: "Connect Discord" })
      .getAttribute("href")!;
    const redirect = new URL(href, window.location.origin).searchParams.get(
      "redirect",
    )!;
    await expect(new URL(redirect).searchParams.get("limitSurface")).toBe(
      "duration_stop",
    );
  },
};
export const BillingLimit: Story = {
  args: {
    tier: "basic",
    path: "/portal/server/example/billing?source=discord_limit&limitType=weekly_recording&limitSurface=weekly_after_meeting",
  },
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByText(
        "Compare weekly recording time for this server.",
      ),
    ).toBeVisible();
  },
};

export const LegacyBillingLimit: Story = {
  args: {
    tier: "free",
    billingSource: "stripe",
    path: "/portal/server/example/billing?source=discord_limit&limitType=weekly_recording&limitSurface=manual_start",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByRole("button", { name: "Manage billing" }),
    ).toBeVisible();
    await expect(
      within(canvas.getByTestId("billing-current-plan")).getByText("Free", {
        exact: true,
        selector: "p[data-size=lg]",
      }),
    ).toBeVisible();
  },
};

async function expectAccountTerms(
  canvasElement: HTMLElement,
  interval: "month" | "year",
) {
  const canvas = within(canvasElement);
  const terms = await canvas.findByTestId("basic-intro-terms");
  await expect(terms).toHaveTextContent(
    "Each offer is available once per server. Cannot combine with other offers. Auto-renews. Tax may apply.",
  );
  await expect(terms).not.toHaveTextContent("account-wide plan changes");
  await expect(terms).toHaveTextContent(
    interval === "month"
      ? "$6/month for your first 3 months"
      : "$60 for your first year",
  );
  await expect(canvas.getByLabelText("Regular price")).toHaveStyle({
    "text-decoration-line": "line-through",
  });
}

const saleTags = ["basic-intro"];
export const IntroMonthly: Story = {
  tags: ["basic-intro", "ui-jam-revision"],
  args: { introStatus: "available" },
  play: async ({ canvasElement }) => expectAccountTerms(canvasElement, "month"),
};
export const IntroMonthlyLight: Story = {
  ...IntroMonthly,
  args: { ...IntroMonthly.args, colorScheme: "light" },
};
export const IntroAnnual: Story = {
  tags: ["basic-intro", "ui-jam-revision"],
  args: {
    introStatus: "available",
    path: "/upgrade/select-server?serverId=example&interval=year",
  },
  play: async ({ canvasElement }) => expectAccountTerms(canvasElement, "year"),
};
export const IntroProAnnual: Story = {
  ...IntroAnnual,
  args: {
    ...IntroAnnual.args,
    path: "/upgrade/select-server?serverId=example&plan=pro&interval=year",
  },
};
export const IntroLoading: Story = {
  tags: saleTags,
  args: { introStatus: "available", loadingBilling: true },
};
export const IntroUnavailable: Story = {
  tags: saleTags,
  args: { introStatus: "unavailable" },
};
export const IntroStaleQuote: Story = {
  tags: saleTags,
  args: { introStatus: "available", staleQuote: true },
};
export const IntroFrozenRetry: Story = {
  tags: saleTags,
  args: {
    introStatus: "available",
    path: "/upgrade/select-server?serverId=example&promo=SAVE20",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitForBasicCheckout(canvas);
    await userEvent.click(
      canvas.getByRole("button", { name: "Continue with Basic" }),
    );
    await waitFor(() =>
      expect(
        canvas.getByRole("button", { name: "Retry checkout" }),
      ).toBeEnabled(),
    );
  },
};
export const IntroCheckoutPending: Story = {
  ...IntroFrozenRetry,
  args: { ...IntroFrozenRetry.args, pendingCheckout: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const basic = await canvas.findByRole("button", {
      name: "Continue with Basic",
    });
    await waitFor(() => expect(basic).toBeEnabled());
    await userEvent.click(basic);
    await waitFor(() => expect(basic).toBeDisabled());
    await expect(
      canvas.getByRole("button", { name: "Continue with Pro" }),
    ).toBeDisabled();
  },
};
export const IntroExpired: Story = {
  tags: saleTags,
  args: { introStatus: "expired" },
};
export const IntroInactive: Story = {
  tags: saleTags,
  args: { introStatus: "inactive" },
};
export const IntroIneligible: Story = {
  tags: saleTags,
  args: { introStatus: "ineligible", tier: "basic" },
};
export const IntroLegacy: Story = {
  tags: saleTags,
  args: { introStatus: "ineligible", billingSource: "stripe" },
};
export const IntroPromotionConflict: Story = {
  tags: saleTags,
  args: {
    introStatus: "available",
    path: "/upgrade/select-server?serverId=example&promo=SAVE20",
  },
};
export const IntroPromotionChosen: Story = {
  tags: saleTags,
  args: {
    introStatus: "available",
    path: "/upgrade/select-server?serverId=example&promo=SAVE20&offerChoice=promotion",
  },
};
export const HomePlans: Story = {
  tags: ["homepage-plans"],
  parameters: { layout: "fullscreen" },
  args: { path: "/", signedIn: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const summary = within(
      await canvas.findByRole("region", { name: "Plans" }),
    );
    await expect(
      summary.getByRole("heading", {
        name: "Record up to 4 hours per meeting",
      }),
    ).toBeVisible();
    await expect(summary.getByText("20 hours a week")).toBeVisible();
    await expect(summary.getByText("No weekly limit")).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Pricing" })).toHaveAttribute(
      "href",
      "/upgrade?source=homepage_pricing",
    );
    await expect(
      summary.getByRole("link", { name: "See pricing" }),
    ).toHaveAttribute("href", "/upgrade?source=homepage_pricing");
    await expect(canvas.queryByTestId("basic-intro-terms")).toBeNull();
  },
};
export const HomePlansMobile: Story = {
  ...HomePlans,
  tags: ["homepage-plans"],
  args: { ...HomePlans.args, colorScheme: "light" },
};
export const IntroPublicPricing: Story = {
  tags: ["basic-intro", "ui-jam-revision", "homepage-plans"],
  args: {
    introStatus: "available",
    path: "/upgrade?source=homepage_pricing",
    signedIn: false,
  },
  play: async ({ canvasElement }) => expectAccountTerms(canvasElement, "month"),
};
export const IntroPublicPricingAnnual: Story = {
  ...IntroPublicPricing,
  tags: ["basic-intro", "ui-jam-revision", "homepage-plans"],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText("Annual"));
    await expect(await canvas.findByText("$60 / yr")).toBeVisible();
    await expectAccountTerms(canvasElement, "year");
  },
};
export const IntroBillingFree: Story = {
  tags: ["basic-intro", "ui-jam-revision"],
  args: { introStatus: "available", path: "/portal/server/example/billing" },
  play: async ({ canvasElement }) => expectAccountTerms(canvasElement, "month"),
};
export const IntroBillingAnnual: Story = {
  tags: ["basic-intro", "ui-jam-revision"],
  args: {
    introStatus: "available",
    path: "/portal/server/example/billing?interval=year",
  },
  play: async ({ canvasElement }) => expectAccountTerms(canvasElement, "year"),
};
export const IntroMonthlySubscriber: Story = {
  tags: saleTags,
  args: {
    tier: "basic",
    introStatus: "ineligible",
    subscriptionDetails: monthlySubscriber,
    path: "/portal/server/example/billing",
  },
};
export const IntroAnnualSubscriber: Story = {
  ...IntroMonthlySubscriber,
  args: {
    ...IntroMonthlySubscriber.args,
    subscriptionDetails: annualSubscriber,
  },
};
export const IntroAnnualPaymentUnavailable: Story = {
  ...IntroAnnualSubscriber,
  args: {
    ...IntroAnnualSubscriber.args,
    subscriptionDetails: {
      ...annualSubscriber,
      firstYearPayment: { status: "unavailable" },
    },
  },
};
export const IntroAnnualNormalRenewal: Story = {
  ...IntroAnnualSubscriber,
  args: {
    ...IntroAnnualSubscriber.args,
    subscriptionDetails: { ...annualSubscriber, firstYearPayment: null },
  },
};
export const PaymentSettling: Story = {
  ...IntroAnnualSubscriber,
  tags: ["basic-intro", "payment-progress"],
  play: async ({ canvasElement }) => {
    const current = within(
      await within(canvasElement).findByTestId("billing-current-plan"),
    );
    await expect(current.getByText("Free", { exact: true })).toBeVisible();
    await expect(current.queryAllByText(/incomplete/i)).toHaveLength(0);
  },
  args: {
    ...IntroAnnualSubscriber.args,
    paymentSettling: true,
    tier: "free",
    billingSource: "stripe",
    subscriptionDetails: {
      ...annualSubscriber,
      paymentProgress: "processing",
      firstYearPayment: { status: "unavailable" },
    },
  },
};
export const PaymentNeedsAttention: Story = {
  ...PaymentSettling,
  tags: ["basic-intro", "payment-progress"],
  args: {
    ...PaymentSettling.args,
    subscriptionDetails: {
      ...annualSubscriber,
      paymentProgress: "action_required",
      firstYearPayment: { status: "unavailable" },
    },
  },
};
export const PaymentStatusUnavailable: Story = {
  ...PaymentSettling,
  tags: ["basic-intro", "payment-progress"],
  args: {
    ...PaymentSettling.args,
    subscriptionDetails: {
      ...annualSubscriber,
      paymentProgress: "unavailable",
      firstYearPayment: { status: "unavailable" },
    },
  },
};
export const IntroAnnualSharedRestriction: Story = {
  ...IntroAnnualSubscriber,
  args: {
    ...IntroAnnualSubscriber.args,
    subscriptionDetails: {
      ...annualSubscriber,
      planChangesRestricted: true,
      planChangeRestrictionEndsAt: null,
    },
  },
};
export const IntroSubscriberCanceled: Story = {
  ...IntroAnnualSubscriber,
  tags: ["cancellation-status"],
  args: {
    ...IntroAnnualSubscriber.args,
    cancellationAt: annualSubscriber.renewalAt,
    subscriptionDetails: { ...annualSubscriber, cancelAtPeriodEnd: true },
  },
  play: async ({ canvasElement }) => {
    const current = within(
      await within(canvasElement).findByTestId("billing-current-plan"),
    );
    await expect(
      await current.findByText("Renewal off", { exact: true }),
    ).toBeVisible();
    await expect(current.queryByText(/next billing/)).toBeNull();
    await expect(
      current.getByRole("button", { name: "Turn renewal back on" }),
    ).toBeEnabled();
    await expect(current.queryByText("ACTIVE", { exact: true })).toBeNull();
  },
};
export const CancellationPriceUnavailable: Story = {
  ...IntroSubscriberCanceled,
  args: {
    ...IntroSubscriberCanceled.args,
    subscriptionDetails: { status: "unavailable" },
  },
  play: async ({ canvasElement }) => {
    const current = within(
      await within(canvasElement).findByTestId("billing-current-plan"),
    );
    await expect(
      await current.findByText(/Your Basic plan ends/),
    ).toBeVisible();
    await expect(current.queryByText(/next billing/)).toBeNull();
  },
};
export const IntroProviderUnavailable: Story = {
  ...IntroAnnualSubscriber,
  args: {
    ...IntroAnnualSubscriber.args,
    subscriptionDetails: { status: "unavailable" },
  },
};
export const IntroAnnualLight: Story = {
  ...IntroAnnual,
  args: { ...IntroAnnual.args, colorScheme: "light" },
};
export const IntroPublicPricingLight: Story = {
  ...IntroPublicPricing,
  args: { ...IntroPublicPricing.args, colorScheme: "light" },
};
export const IntroPublicPricingAnnualLight: Story = {
  ...IntroPublicPricingAnnual,
  args: { ...IntroPublicPricingAnnual.args, colorScheme: "light" },
};
export const IntroBillingFreeLight: Story = {
  ...IntroBillingFree,
  args: { ...IntroBillingFree.args, colorScheme: "light" },
};
export const IntroBillingAnnualLight: Story = {
  ...IntroBillingAnnual,
  args: { ...IntroBillingAnnual.args, colorScheme: "light" },
};
export const IntroAnnualSubscriberLight: Story = {
  ...IntroAnnualSubscriber,
  args: { ...IntroAnnualSubscriber.args, colorScheme: "light" },
};
export const IntroMonthlySubscriberLight: Story = {
  ...IntroMonthlySubscriber,
  args: { ...IntroMonthlySubscriber.args, colorScheme: "light" },
};

export const DirectCanceledHistory: Story = {
  tags: ["integration-terminal-history"],
  args: { terminalStatus: "canceled", introStatus: "inactive" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitForBasicCheckout(canvas);
    await expect(
      canvas.getByRole("button", { name: "Continue with Pro" }),
    ).toBeEnabled();
  },
};
export const DirectExpiredHistory: Story = {
  ...DirectCanceledHistory,
  tags: ["integration-terminal-history"],
  args: { ...DirectCanceledHistory.args, terminalStatus: "incomplete_expired" },
};

export const DirectCompedTerminalHistory: Story = {
  tags: ["integration-comp-history"],
  args: {
    tier: "basic",
    billingSource: "manual_comp",
    terminalStatus: "incomplete_expired",
    introStatus: "inactive",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitForBasicCheckout(canvas);
    await expect(
      canvas.getByText("Current plan: Basic (complimentary)"),
    ).toBeVisible();
  },
};
export const PublicOfferUnavailable: Story = {
  tags: ["integration-offer-guards", "homepage-plans"],
  args: {
    path: "/upgrade?source=homepage_pricing",
    signedIn: false,
    introStatus: "unavailable",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByRole("button", { name: "Refresh offers" }),
    ).toBeEnabled();
    await expect(
      canvas.getByRole("button", { name: "Continue with Pro" }),
    ).toBeEnabled();
    await expect(
      canvas.getByRole("button", { name: "Continue with Basic" }),
    ).toBeDisabled();
  },
};

export const SignedOutUpgradeShort: Story = {
  args: {
    signedIn: false,
    path: "/upgrade/select-server?serverId=example&source=discord_limit&interval=year",
  },
  tags: ["upgrade-viewport"],
};
export const SignedOutUpgradeMobile: Story = {
  ...SignedOutUpgradeShort,
  tags: ["upgrade-viewport"],
};

export const SignedOutUpgradeMonthlyShort: Story = {
  ...SignedOutUpgradeShort,
  args: {
    signedIn: false,
    path: "/upgrade/select-server?serverId=example&source=discord_limit&interval=month",
  },
  tags: ["upgrade-viewport"],
};
export const SignedOutUpgradeMonthlyMobile: Story = {
  ...SignedOutUpgradeMonthlyShort,
  tags: ["upgrade-viewport"],
};
