import { Alert } from "@mantine/core";
import { DISCORD_MEETING_LENGTHS } from "../../constants";
import type { RecordingLimitContext } from "../../utils/purchaseAnalytics";

export default function RecordingPlanContext({
  context,
}: {
  context?: RecordingLimitContext;
}) {
  if (!context) return null;
  return (
    <Alert color="blue" title="Recording time">
      {context.limitType === "weekly_recording"
        ? "Compare weekly recording time for this server."
        : `Free allows ${DISCORD_MEETING_LENGTHS.free} per meeting. Basic and Pro allow up to ${DISCORD_MEETING_LENGTHS.basic}.`}
    </Alert>
  );
}
