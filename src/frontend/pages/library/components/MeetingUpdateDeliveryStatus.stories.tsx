import type { ComponentProps } from "react";
import { expect, within } from "storybook/test";
import { MeetingUpdateDeliveryStatus } from "./MeetingUpdateDeliveryStatus";

type Props = ComponentProps<typeof MeetingUpdateDeliveryStatus>;
const base = {
  desiredRevision: 3,
  syncedRevision: null,
  lastSuccess: { at: 1767225600, contentRevision: 2 },
};
export default {
  title: "Library/MeetingUpdateDeliveryStatus",
  tags: ["meeting-update-delivery"],
  component: MeetingUpdateDeliveryStatus,
  render: (args: Props) => (
    <div style={{ maxWidth: 640, padding: 16 }}>
      <MeetingUpdateDeliveryStatus {...args} />
    </div>
  ),
};
export const Pending = {
  args: {
    delivery: { ...base, status: "pending", reason: null, pollable: true },
    showSaveConfirmation: true,
  } satisfies Props,
  play: async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    await expect(within(canvasElement).getByRole("status")).toHaveTextContent(
      /^Saved\. Updating Discord\.$/,
    );
  },
};
export const PendingOnOpen = {
  args: { delivery: Pending.args.delivery } satisfies Props,
  play: async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    await expect(within(canvasElement).getByRole("status")).toHaveTextContent(
      /^Updating Discord\.$/,
    );
  },
};
export const Synced = {
  args: {
    showSaveConfirmation: true,
    delivery: {
      ...base,
      status: "synced",
      reason: null,
      pollable: false,
      syncedRevision: 3,
      lastSuccess: { at: 1767225600, contentRevision: 3 },
    },
  } satisfies Props,
};
export const Attention = {
  args: {
    showSaveConfirmation: true,
    delivery: {
      ...base,
      status: "blocked",
      reason: "retry_exhausted",
      pollable: false,
    },
  } satisfies Props,
};
export const MissingOriginalPost = {
  args: {
    delivery: {
      status: "blocked",
      reason: "missing_target",
      pollable: false,
      desiredRevision: 0,
      syncedRevision: null,
      lastSuccess: null,
    },
  } satisfies Props,
  play: async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const notice = within(canvasElement).getByRole("status");
    await expect(notice).toHaveTextContent(
      /^The original Discord post is missing\.$/,
    );
  },
};
export const Held = {
  args: {
    showSaveConfirmation: true,
    delivery: {
      ...base,
      status: "held",
      reason: "explicit_hold",
      pollable: false,
    },
  } satisfies Props,
};
export const UncertainMobile = {
  args: {
    delivery: {
      ...base,
      status: "uncertain",
      reason: "provider_outcome_unknown",
      pollable: false,
    },
  } satisfies Props,
};
export const PendingMobile = { args: Pending.args };
export const HeldTablet = { args: Held.args };
export const Unpublished = {
  args: {
    showSaveConfirmation: true,
    delivery: {
      ...base,
      status: "unpublished",
      reason: null,
      pollable: false,
      lastSuccess: null,
    },
  } satisfies Props,
};
