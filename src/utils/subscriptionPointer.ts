import type { GuildSubscription } from "../types/db";

export function sameSubscriptionPointer(
  left: GuildSubscription | undefined,
  right: GuildSubscription | undefined,
) {
  return (
    Boolean(left) === Boolean(right) &&
    left?.stripeSubscriptionId === right?.stripeSubscriptionId &&
    left?.stripeSyncRevision === right?.stripeSyncRevision
  );
}
