import type { LiveMeetingStatusResponse } from "../../types/liveMeeting";
import { apiFetch } from "./apiClient";
import { timeLiveRequest } from "./responseTiming";

export function fetchLiveMeetingStatus(
  guildId: string,
  meetingId: string,
): Promise<LiveMeetingStatusResponse> {
  return timeLiveRequest("live.status", () =>
    apiFetch<LiveMeetingStatusResponse>(
      `/api/live/${guildId}/${meetingId}/status`,
    ),
  );
}

export function endLiveMeeting(
  guildId: string,
  meetingId: string,
): Promise<{ status: string }> {
  return timeLiveRequest("live.end", () =>
    apiFetch<{ status: string }>(`/api/live/${guildId}/${meetingId}/end`, {
      method: "POST",
    }),
  );
}
