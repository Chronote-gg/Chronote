import type { Meta, StoryObj } from "@storybook/react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import {
  canceledScheduledRenewalFixture,
  renewalGraceFixture,
} from "./renewalGraceFixtures";
import { previewChangeReview } from "./billingChangeFixtures";
import { monthlySubscriber } from "./basicIntroFixtures";
import { UpgradePreview } from "../storybook/UpgradePreview";

export default {
  title: "Pages/UpgradePlans",
  tags: ["upgrade-plans"],
  component: UpgradePreview,
} satisfies Meta<typeof UpgradePreview>;

type Story = StoryObj<typeof UpgradePreview>;

export const BillingCompedKnownPrice: Story = {
  tags: ["billing-comp-pricing"],
  args: {
    tier: "basic",
    billingSource: "manual_comp",
    introStatus: "ineligible",
    colorScheme: "light",
    path: "/portal/server/example/billing",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByText(/This is normally \$10 \/ mo\./),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Start paying for Basic" }),
    ).toBeEnabled();
    await expect(
      canvas.queryByRole("button", { name: "Manage billing" }),
    ).toBeNull();
  },
};
export const BillingCompedMissingPrice: Story = {
  ...BillingCompedKnownPrice,
  tags: ["billing-comp-pricing"],
  args: {
    ...BillingCompedKnownPrice.args,
    missingPrices: true,
    colorScheme: "dark",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByText(/Regular pricing is unavailable right now\./),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Start paying for Basic" }),
    ).toBeDisabled();
    await expect(
      canvas.queryByRole("button", { name: "Manage billing" }),
    ).toBeNull();
  },
};

export const BillingFree: Story = {
  args: { path: "/portal/server/example/billing" },
};
export const BillingCanceledSubscription: Story = {
  tags: ["integration-terminal-history"],
  args: { path: "/portal/server/example/billing", terminalStatus: "canceled" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const currentPlan = await canvas.findByTestId("billing-current-plan");
    await expect(currentPlan).toHaveTextContent("Free");
    await expect(currentPlan).not.toHaveTextContent("Canceled");
    await expect(currentPlan).not.toHaveTextContent("No subscription needed");
    await waitFor(() =>
      expect(
        canvas.getByRole("button", { name: "Get Basic again" }),
      ).toBeEnabled(),
    );
    await expect(
      canvas.getByRole("button", { name: "Upgrade to Pro" }),
    ).toBeEnabled();
    const history = canvas.getByTestId("billing-payment-history");
    await userEvent.click(
      within(history).getByRole("button", { name: "Payment history" }),
    );
    await expect(history).toHaveTextContent("Previous subscription: Canceled");
    await expect(
      within(history).getByRole("button", {
        name: "View invoices and receipts",
      }),
    ).toBeEnabled();
  },
};

export const BillingCanceledWithIntro: Story = {
  ...BillingCanceledSubscription,
  tags: ["integration-terminal-history"],
  args: { ...BillingCanceledSubscription.args, introStatus: "available" },
  play: async (context) => {
    await BillingCanceledSubscription.play?.(context);
    const canvas = within(context.canvasElement);
    await expect(canvas.getByTestId("basic-intro-terms")).toHaveTextContent(
      "$6/month",
    );
    await userEvent.click(
      within(canvas.getByTestId("billing-interval")).getByText("Annual", {
        exact: true,
      }),
    );
    await expect(canvas.getByTestId("basic-intro-terms")).toHaveTextContent(
      "$60",
    );
  },
};
export const BillingCanceledOfferUnavailable: Story = {
  ...BillingCanceledSubscription,
  tags: ["integration-terminal-history"],
  args: { ...BillingCanceledSubscription.args, introStatus: "unavailable" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByTestId("billing-current-plan"),
    ).toHaveTextContent("Free");
    await expect(
      canvas.getByTestId("billing-current-plan"),
    ).not.toHaveTextContent("Canceled");
    await userEvent.click(
      canvas.getByRole("button", { name: "Payment history" }),
    );
    await expect(
      canvas.getByTestId("billing-payment-history"),
    ).toHaveTextContent("Previous subscription: Canceled");
    await expect(
      canvas.getByRole("button", { name: "Get Basic again" }),
    ).toBeDisabled();
    await expect(
      canvas.getByRole("button", { name: "Upgrade to Pro" }),
    ).toBeEnabled();
    await expect(
      canvas.getByRole("button", { name: "View invoices and receipts" }),
    ).toBeEnabled();
  },
};

export const BillingPaid: Story = {
  args: { path: "/portal/server/example/billing", tier: "basic" },
  play: async ({ canvasElement }) => {
    const current = await within(canvasElement).findByTestId(
      "billing-current-plan",
    );
    await expect(current).toHaveTextContent("Max meeting length: 4 hours");
    await expect(current).toHaveTextContent(
      "Recording time per rolling week: 20 hours",
    );
  },
};

export const BillingExpiredSubscription: Story = {
  tags: ["integration-terminal-history"],
  args: {
    path: "/portal/server/example/billing",
    terminalStatus: "incomplete_expired",
    introStatus: "inactive",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByTestId("billing-current-plan"),
    ).toHaveTextContent("Free");
    const history = canvas.getByTestId("billing-payment-history");
    await userEvent.click(
      within(history).getByRole("button", { name: "Payment history" }),
    );
    await expect(history).toHaveTextContent("Previous subscription: Expired");
    await expect(history).not.toHaveTextContent("paid");
    await expect(
      canvas.getByRole("button", { name: "Get Basic again" }),
    ).toBeEnabled();
    await expect(
      canvas.getByRole("button", { name: "Upgrade to Pro" }),
    ).toBeEnabled();
  },
};

export const BillingCompedTerminalHistory: Story = {
  tags: ["integration-comp-history"],
  args: {
    path: "/portal/server/example/billing",
    tier: "basic",
    billingSource: "manual_comp",
    terminalStatus: "canceled",
    introStatus: "inactive",
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() =>
      expect(
        canvas.getByRole("button", { name: "Start paying for Basic" }),
      ).toBeEnabled(),
    );
    await expect(canvas.getByTestId("billing-current-plan")).toHaveTextContent(
      "Basic",
    );
    await userEvent.click(
      canvas.getByRole("button", { name: "Payment history" }),
    );
    await expect(
      canvas.getByTestId("billing-payment-history"),
    ).toHaveTextContent("Previous subscription: Canceled");
  },
};

export const BillingPlanChangeReview: Story = {
  tags: ["integration-plan-change"],
  args: {
    path: "/portal/server/example/billing",
    tier: "basic",
    subscriptionDetails: monthlySubscriber,
    introStatus: "available",
    change: { kind: "none", enabled: true },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", { name: "Compare plans" }),
    );
    await waitFor(() =>
      expect(
        canvas.getByTestId("billing-plans").getBoundingClientRect().bottom + 1,
      ).toBeGreaterThanOrEqual(
        canvas.getByTestId("billing-plan-pro").getBoundingClientRect().bottom,
      ),
    );
    const root = canvasElement.ownerDocument.scrollingElement;
    if (!root) throw new Error("Missing document scroll container");
    root.scrollTop = root.scrollHeight;
    const before = root.scrollTop;
    await expect(before).toBeGreaterThan(0);
    await userEvent.click(
      await canvas.findByRole("button", { name: "Review Pro" }),
    );
    const review = await canvas.findByTestId("billing-change-review");
    await waitFor(() => {
      const bounds = review.getBoundingClientRect();
      expect(bounds.top).toBeGreaterThanOrEqual(0);
      expect(bounds.bottom).toBeLessThanOrEqual(window.innerHeight);
    });
    await expect(review).toHaveTextContent("Change to Pro");
    await expect(review).toHaveTextContent("$9");
    await expect(canvas.getByTestId("billing-current-plan")).toHaveTextContent(
      "Basic",
    );
    await expect(
      within(review).getByRole("button", { name: "Confirm and pay $9" }),
    ).toBeEnabled();
  },
};
export const BillingScheduledChange: Story = {
  tags: ["integration-plan-change"],
  args: {
    ...BillingPlanChangeReview.args,
    tier: "pro",
    subscriptionDetails: {
      ...monthlySubscriber,
      priceId: "pro",
      unitAmount: 2400,
      discountedUnitAmount: null,
      discount: null,
    },
    change: {
      ...previewChangeReview({
        tier: "basic",
        interval: "month",
        expectedOffer: "basic_intro_v1",
      }),
      state: "scheduled",
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByText("Plan change scheduled"),
    ).toBeVisible();
    await userEvent.click(
      canvas.getByRole("button", { name: "Cancel scheduled change" }),
    );
    await waitFor(() =>
      expect(
        canvas.queryByText("Plan change scheduled"),
      ).not.toBeInTheDocument(),
    );
  },
};

export const BillingPlanChangePayment: Story = {
  tags: ["integration-plan-change"],
  args: {
    ...BillingPlanChangeReview.args,
    change: {
      ...previewChangeReview({
        tier: "pro",
        interval: "month",
        expectedOffer: "none",
      }),
      state: "accepted",
      paymentUrl: "https://example.invalid/preview-payment",
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const review = await canvas.findByTestId("billing-change-review");
    await expect(
      await within(review).findByRole("button", { name: "Continue payment" }),
    ).toBeEnabled();
    await expect(canvas.getByTestId("billing-current-plan")).toHaveTextContent(
      "Basic",
    );
    await expect(
      within(review).getByRole("button", { name: "Cancel change" }),
    ).toBeEnabled();
  },
};
export const BillingPlanChangeMobile: Story = {
  tags: ["integration-plan-change"],
  ...BillingPlanChangeReview,
  args: { ...BillingPlanChangeReview.args, width: 390 },
};
export const BillingScheduledChangePending: Story = {
  tags: ["integration-plan-change"],
  ...BillingScheduledChange,
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByText("Plan change scheduled"),
    ).toBeVisible();
  },
};

export const BillingTerminalChangeRecovery: Story = {
  tags: ["integration-plan-change"],
  args: {
    ...BillingPlanChangeReview.args,
    tier: "free",
    terminalStatus: "canceled",
    subscriptionDetails: undefined,
    change: previewChangeReview({
      tier: "pro",
      interval: "month",
      expectedOffer: "none",
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const review = await canvas.findByTestId("billing-change-review");
    await expect(canvas.getByTestId("billing-current-plan")).toHaveTextContent(
      "Free",
    );
    await userEvent.click(within(review).getByRole("button", { name: "Back" }));
    await waitFor(() =>
      expect(
        canvas.queryByTestId("billing-change-review"),
      ).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(
        canvas.getByRole("button", { name: "Get Basic again" }),
      ).toBeEnabled(),
    );
  },
};

async function verifyRecoveryPreview({
  canvasElement,
}: {
  canvasElement: HTMLElement;
}) {
  await waitFor(() =>
    expect(
      within(canvasElement).getByTestId("billing-renewal-grace"),
    ).toBeVisible(),
  );
  await expect(
    within(canvasElement).queryByText("Something went wrong!"),
  ).not.toBeInTheDocument();
}
export const RenewalGraceBasic: Story = {
  play: verifyRecoveryPreview,
  args: {
    path: "/portal/server/example/billing",
    tier: "basic",
    recovery: renewalGraceFixture(),
  },
  tags: ["renewal-grace"],
};
export const RenewalGraceScheduled: Story = {
  play: verifyRecoveryPreview,
  args: {
    path: "/portal/server/example/billing",
    tier: "pro",
    recovery: renewalGraceFixture({ priorTier: "pro", scheduledChange: true }),
  },
  tags: ["renewal-grace"],
};
export const RenewalGraceCanceled: Story = {
  play: verifyRecoveryPreview,
  args: {
    path: "/portal/server/example/billing",
    tier: "pro",
    recovery: canceledScheduledRenewalFixture(),
  },
  tags: ["renewal-grace"],
};
export const RenewalGraceScheduledMobile: Story = {
  ...RenewalGraceScheduled,
  args: { ...RenewalGraceScheduled.args, width: 390 },
  tags: ["renewal-grace"],
};
export const RenewalGraceProcessing: Story = {
  play: verifyRecoveryPreview,
  args: {
    path: "/portal/server/example/billing",
    tier: "basic",
    recovery: renewalGraceFixture({
      status: "settlement_pending",
      paymentUrl: null,
    }),
  },
  tags: ["renewal-grace"],
};

export const BillingAskHistoryShort: Story = {
  ...BillingFree,
  tags: ["upgrade-viewport"],
  play: async ({ canvasElement }) => {
    const rewards = await within(canvasElement).findAllByText(
      "Ask across accessible meeting history",
    );
    await expect(rewards).toHaveLength(3);
    await expect(
      within(canvasElement).queryByText(/wider Ask history|deeper recall/i),
    ).toBeNull();
  },
};
export const BillingAskHistoryMobile: Story = {
  ...BillingAskHistoryShort,
  tags: ["upgrade-viewport"],
};
