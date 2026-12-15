import type { MeetingEvent } from "../types/meetingTimeline";

type PlaybackEvent = Pick<
  MeetingEvent,
  "id" | "offsetSeconds" | "speechRanges"
>;

export function activePlaybackRows(
  voice: readonly PlaybackEvent[],
  position: number,
): string[] {
  const verified = voice
    .filter((event) =>
      event.speechRanges?.some(
        ({ start, end }) => start <= position && position < end,
      ),
    )
    .map(({ id }) => id);
  if (verified.length) return verified;
  let latest: PlaybackEvent | undefined;
  let latestOffset = 0;
  for (const event of voice) {
    const offset = event.offsetSeconds;
    if (offset !== undefined && offset >= latestOffset && offset <= position) {
      latest = event;
      latestOffset = offset;
    }
  }
  return latest && !latest.speechRanges?.length ? [latest.id] : [];
}
