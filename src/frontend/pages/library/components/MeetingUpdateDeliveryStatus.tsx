import { Text } from "@mantine/core";
import type {
  MeetingUpdatePublicDelivery,
  MeetingUpdatePublicReason,
} from "../../../../services/meetingUpdateStatus";

const explanations: Record<MeetingUpdatePublicReason, string> = {
  access_changed: "Sharing changed, so these edits won’t post to Discord.",
  explicit_hold: "Discord updates are paused.",
  inaccessible_destination: "Check Chronote’s access to the Discord channel.",
  initial_publication_unsettled:
    "The first Discord post hasn’t been confirmed.",
  legacy_publication_unknown: "The original Discord post couldn’t be verified.",
  missing_target: "The original Discord post is missing.",
  not_submitted: "Discord hasn’t accepted this update yet.",
  provider_outcome_unknown: "The Discord update couldn’t be confirmed.",
  provider_rejected: "Discord rejected the update.",
  rate_limited: "Discord asked Chronote to wait.",
  repair_publication_unsettled: "Discord updates are paused during a repair.",
  retry_exhausted: "Discord didn’t update after several tries.",
  stored_only: "These edits won’t post to Discord.",
  unsupported_layout: "This type of Discord post can’t be updated.",
};
export function meetingUpdateSaveCopy(
  delivery: MeetingUpdatePublicDelivery,
): string {
  switch (delivery.status) {
    case "pending":
      return "Saved. Updating Discord.";
    case "synced":
      return "Saved. Discord is up to date.";
    case "held":
    case "blocked":
    case "uncertain":
      return "Saved in Chronote. " + explanations[delivery.reason];
    case "unpublished":
      return "Saved.";
  }
}

export function MeetingUpdateDeliveryStatus({
  delivery,
}: {
  delivery: MeetingUpdatePublicDelivery;
}) {
  // A hold at revision zero describes the original publication policy.
  // There is no saved edit waiting to be sent. Initial capture and posting
  // issues have their own notices.
  if (
    delivery.status === "unpublished" ||
    (delivery.status === "held" && delivery.desiredRevision === 0)
  )
    return null;

  return (
    <Text
      role="status"
      aria-live="polite"
      data-testid="meeting-update-delivery"
      size="sm"
      py="xs"
      c={
        delivery.status === "blocked" || delivery.status === "uncertain"
          ? "yellow"
          : "dimmed"
      }
    >
      {meetingUpdateSaveCopy(delivery)}
    </Text>
  );
}
