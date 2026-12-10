import { Badge } from "@mantine/core";
import type { LiveMeetingStatus } from "../../types/liveMeeting";

const STATUS_BADGES: Partial<
  Record<LiveMeetingStatus, { label: string; color: string }>
> = {
  unavailable: { color: "yellow", label: "Status unavailable" },
  interrupted: { color: "yellow", label: "Interrupted" },
  starting: { color: "blue", label: "Starting" },
  failed: { color: "red", label: "Failed" },
  in_progress: { color: "red", label: "Live" },
  processing: { color: "yellow", label: "Processing" },
};

export function MeetingStatusBadge({
  status,
  liveLabel,
}: {
  status?: LiveMeetingStatus;
  liveLabel?: string;
}) {
  const badge = status && STATUS_BADGES[status];
  if (!badge) return null;
  return (
    <Badge color={badge.color} variant="light">
      {status === "in_progress" && liveLabel ? liveLabel : badge.label}
    </Badge>
  );
}
