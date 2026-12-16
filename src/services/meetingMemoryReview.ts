import {
  checkUserMeetingAccess,
  type MeetingAccessContext,
} from "./meetingAccessService";
import { listRecentMeetingsForGuildService } from "./meetingHistoryService";
import { readMemoryPolicy } from "./meetingMemoryPolicy";
import { sourceTopic } from "./meetingMemoryTopics";
import { config } from "./configService";

// A manager can control the setting without inheriting access to its sources.
// Review uses the confirmed base records, never a potentially stale index image.
export async function reviewMeetingTopics(
  guildId: string,
  userId: string,
  epoch: string,
) {
  const policy = await readMemoryPolicy(guildId);
  if (
    !config.context.enableMemory ||
    !policy?.enabled ||
    policy.epoch !== epoch
  )
    return [];
  const recent = await listRecentMeetingsForGuildService(guildId, 12, {
    confirmCurrent: true,
  });
  const accessContext: MeetingAccessContext = new Map();
  const topics = [];
  const now = Date.now();
  for (const meeting of recent) {
    if (meeting.guildId !== guildId) continue;
    const topic = sourceTopic(meeting, policy, now);
    if (!topic) continue;
    const access = await checkUserMeetingAccess({
      guildId,
      meeting,
      userId,
      accessContext,
    });
    if (access.allowed === true)
      topics.push({ topic, timestamp: meeting.timestamp });
  }
  return (await readMemoryPolicy(guildId))?.epoch === policy.epoch
    ? topics
    : [];
}
