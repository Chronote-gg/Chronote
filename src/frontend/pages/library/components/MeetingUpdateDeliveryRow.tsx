import type { MeetingDetails } from "../../../utils/meetingLibrary";
import type { useMeetingUpdateFeedback } from "../hooks/useMeetingUpdateFeedback";
import { MeetingUpdateDeliveryStatus } from "./MeetingUpdateDeliveryStatus";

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
    !feedback.acknowledgedDelivery &&
    (delivery.status === "synced" || delivery.status === "unpublished")
  )
    return null;
  if (
    delivery.reason === "legacy_publication_unknown" &&
    delivery.desiredRevision === 0
  )
    return null;
  return <MeetingUpdateDeliveryStatus delivery={delivery} />;
}
