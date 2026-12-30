import type { MeetingUpdatePublicDelivery } from "../../../../services/meetingUpdateStatus";
import {
  MEETING_STATUS,
  type MeetingStatus,
} from "../../../../types/meetingLifecycle";
import type { MeetingDetails } from "../../../utils/meetingLibrary";
import type { useMeetingUpdateFeedback } from "../hooks/useMeetingUpdateFeedback";
import { MeetingUpdateDeliveryStatus } from "./MeetingUpdateDeliveryStatus";

function hasInitialPostIssue(
  delivery: MeetingUpdatePublicDelivery,
  status?: MeetingStatus,
) {
  if (delivery.status === "blocked" || delivery.status === "uncertain")
    return true;
  if (delivery.status !== "held") return false;
  // Older meetings can have a Discord post but no delivery tracking.
  if (delivery.reason === "legacy_publication_unknown") return false;
  if (delivery.reason !== "initial_publication_unsettled") return true;
  // Recording and processing also hold edits while the first post is being prepared.
  return (
    status === MEETING_STATUS.COMPLETE ||
    status === MEETING_STATUS.INTERRUPTED ||
    status === MEETING_STATUS.FAILED
  );
}

export function MeetingUpdateDeliveryRow({
  meeting,
  feedback,
}: {
  meeting: MeetingDetails | null;
  feedback: Pick<
    ReturnType<typeof useMeetingUpdateFeedback>,
    "resolveDelivery" | "acknowledgedDelivery"
  >;
}) {
  const delivery = feedback.resolveDelivery(meeting?.updateDelivery);
  if (!delivery) return null;
  if (
    delivery.desiredRevision === 0 &&
    !hasInitialPostIssue(delivery, meeting?.status)
  )
    return null;
  if (
    !feedback.acknowledgedDelivery &&
    (delivery.status === "synced" || delivery.status === "unpublished")
  )
    return null;
  return <MeetingUpdateDeliveryStatus delivery={delivery} />;
}
