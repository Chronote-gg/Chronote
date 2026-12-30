import { TRPCError } from "@trpc/server";
import { ALL_MEETINGS } from "../../types/ask";
import { mapWithConcurrency } from "../../utils/mapWithConcurrency";
import {
  recentAccountMeetings,
  readAccountAskMeeting,
} from "../../services/askAccessService";
import { listGuildChannelsCached } from "../../services/discordCacheService";
import { isDiscordApiError } from "../../services/discordService";
import { auditMeetingAccess } from "../../services/meetingAccessAudit";
import {
  ensureUserCanAccessMeeting,
  type MeetingAccessContext,
} from "../../services/meetingAccessService";
import { listRecentMeetingsForGuildService } from "../../services/meetingHistoryService";
import { resolveMeetingAttendees } from "../../services/meetingSharePayloadService";
import { requireBotInGuild } from "./ensureBotPresence";
import { parseChannelIdTimestamp } from "./meetingEditPermissions";

export type MeetingSummary = Awaited<
  ReturnType<typeof listRecentMeetingsForGuildService>
>[number];

export const resolveMeetingListChannelId = (meeting: MeetingSummary): string =>
  meeting.channelId ??
  parseChannelIdTimestamp(meeting.channelId_timestamp).channelId;

type Reader = {
  user: { id: string };
  meetingAccessContext: MeetingAccessContext;
};
type Filters = {
  serverId: string;
  limit?: number;
  archivedOnly?: boolean;
  includeArchived?: boolean;
};

export async function readAccessibleGuildMeetings(ctx: Reader, input: Filters) {
  await requireBotInGuild(input.serverId);

  const meetings = await listRecentMeetingsForGuildService(
    input.serverId,
    input.limit ?? 25,
    {
      archivedOnly: input.archivedOnly,
      includeArchived: input.includeArchived,
      confirmCurrent: true,
    },
  );

  const accessContext = ctx.meetingAccessContext;
  const allowedMeetings: MeetingSummary[] = [];
  for (const meeting of meetings) {
    const allowed = await ensureUserCanAccessMeeting({
      purpose: "browse",
      guildId: input.serverId,
      meeting,
      userId: ctx.user.id,
      accessContext,
    });
    if (allowed === null) {
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: "Discord rate limited. Please retry.",
      });
    }
    if (allowed) {
      allowedMeetings.push(meeting);
    }
  }

  let channels: Array<{ id: string; name: string; type: number }>;
  try {
    channels = await listGuildChannelsCached(input.serverId);
  } catch (err) {
    if (isDiscordApiError(err) && err.status === 429) {
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: "Discord rate limited. Please retry.",
      });
    }
    console.warn("Unable to resolve guild channels for meeting list", err);
    channels = [];
  }
  const channelMap = new Map(channels.map(({ id, name }) => [id, name]));

  for (const meeting of allowedMeetings) {
    auditMeetingAccess({
      action: "result",
      outcome: "allow",
      actor: ctx.user.id,
      guildId: input.serverId,
      resource: meeting.channelId_timestamp,
      version: meeting.accessVersion ?? 0,
    });
  }
  return { allowedMeetings, channelMap };
}

function displayName(name: string) {
  const label = name.trim().replace(/^@/, "");
  return !label ||
    label === "Unknown" ||
    /^\d{15,22}$|<[@#][!&]?\d+>/.test(label)
    ? null
    : label;
}

type ReferenceSource = { meeting: MeetingSummary; channel?: string };

async function referenceSources(
  ctx: Reader,
  serverId: string,
): Promise<ReferenceSource[]> {
  if (serverId === ALL_MEETINGS) {
    const recent = await recentAccountMeetings(ctx.user.id, 25);
    const sources = await mapWithConcurrency(recent, 4, async (item) => {
      const meeting = await readAccountAskMeeting(
        ctx.user.id,
        item,
        ctx.meetingAccessContext,
      );
      if (!meeting) return;
      const channel =
        item.ownershipScope === "guild" && item.channelName !== item.channelId
          ? item.channelName
          : undefined;
      return { meeting, channel };
    });
    return sources.filter((source) => source !== undefined);
  }
  const { allowedMeetings, channelMap } = await readAccessibleGuildMeetings(
    ctx,
    { serverId },
  );
  return allowedMeetings.map((meeting) => ({
    meeting,
    channel: channelMap.get(resolveMeetingListChannelId(meeting)),
  }));
}

// Expose only labels already shown in meeting detail, in recency order.
export async function readAskReferences(ctx: Reader, serverId: string) {
  const channels = new Set<string>();
  const people = new Set<string>();
  for (const { meeting, channel } of await referenceSources(ctx, serverId)) {
    if (channel) channels.add(channel);
    for (const attendee of resolveMeetingAttendees(meeting)) {
      const name = displayName(attendee);
      if (name) people.add(name);
    }
  }
  return { channels: [...channels], people: [...people].slice(0, 100) };
}
