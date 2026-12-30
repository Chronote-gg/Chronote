import { Text } from "@mantine/core";
import type {
  MeetingUpdatePublicDelivery,
  MeetingUpdatePublicReason,
} from "../../../../services/meetingUpdateStatus";

const explanations: Record<MeetingUpdatePublicReason, string> = {
  access_changed: "Meeting access settings prevent Discord updates.",
  explicit_hold: "Discord updates are paused.",
  inaccessible_destination:
    "Check that Chronote can still post in the Discord channel.",
  initial_publication_unsettled:
    "Chronote couldn’t confirm the first Discord post.",
  legacy_publication_unknown:
    "Chronote couldn’t verify the original Discord post.",
  missing_target: "The original Discord post is missing.",
  not_submitted: "Discord has not accepted this update yet.",
  provider_outcome_unknown:
    "Check the Discord post before sending another update.",
  provider_rejected: "Discord rejected the update.",
  rate_limited: "Discord asked Chronote to wait. It will try again.",
  repair_publication_unsettled: "Chronote is checking the Discord post.",
  retry_exhausted: "Chronote couldn’t update Discord after several attempts.",
  stored_only: "Posting updates to Discord wasn’t allowed for this meeting.",
  unsupported_layout: "Chronote can’t update this type of Discord post.",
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
      return "Saved in Chronote only.";
    case "blocked":
    case "uncertain":
      return "Saved. Discord update needs attention.";
    case "unpublished":
      return "Saved.";
  }
}

function deliveryMessage(
  delivery: MeetingUpdatePublicDelivery,
  showSaveConfirmation: boolean,
) {
  const explanation = delivery.reason && explanations[delivery.reason];
  if (!showSaveConfirmation || delivery.desiredRevision === 0) {
    return (
      explanation ??
      (delivery.status === "pending" ? "Updating Discord." : null)
    );
  }
  const confirmation = meetingUpdateSaveCopy(delivery);
  return explanation ? `${confirmation} ${explanation}` : confirmation;
}

export function MeetingUpdateDeliveryStatus({
  delivery,
  showSaveConfirmation = false,
}: {
  delivery: MeetingUpdatePublicDelivery;
  showSaveConfirmation?: boolean;
}) {
  const message = deliveryMessage(delivery, showSaveConfirmation);
  if (!message) return null;
  return (
    <Text
      role="status"
      size="sm"
      mb={6}
      data-testid="meeting-update-delivery"
      c={
        delivery.status === "blocked" || delivery.status === "uncertain"
          ? "yellow"
          : "dimmed"
      }
    >
      {message}
    </Text>
  );
}
