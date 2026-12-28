import { CONFIG_KEYS } from "../config/keys";
import { ALL_MEETINGS } from "../types/ask";
import type {
  MeetingRef,
  MeetingSearchPrincipal,
} from "../types/meetingSearch";
import { getMeetingHistoryRepository } from "../repositories/meetingHistoryRepository";
import { isPersonalMeeting } from "../utils/meetingOwnership";
import { config } from "./configService";
import {
  resolveGuildReader,
  type GuildReader,
  type MeetingAccessContext,
} from "./guildReaderService";
import { ensureMcpMeetingAccess } from "./mcpMeetingAccess";
import { McpMeetingAccessError } from "./mcpMeetingErrors";
import { listMcpServersForUser } from "./mcpMeetingServers";
import { listMcpMyMeetings } from "./mcpMeetingService";
import { runInBatches } from "../utils/runInBatches";
import {
  getSnapshotBoolean,
  getSnapshotEnum,
  resolveConfigSnapshot,
} from "./unifiedConfigService";

export const resolveAskSettings = async (guildId: string) => {
  const features = {
    agentEnabled: config.mock.enabled || config.ask.agentEnabled,
    searchEnabled: config.mock.enabled || config.search.enabled,
  };
  if (guildId === ALL_MEETINGS)
    return {
      ...features,
      askMembersEnabled: true,
      askSharingPolicy: "off" as const,
    };
  const snapshot = await resolveConfigSnapshot({ guildId }, { strict: true });
  const askMembersEnabled = getSnapshotBoolean(
    snapshot,
    CONFIG_KEYS.ask.membersEnabled,
  );
  const askSharingPolicy =
    getSnapshotEnum(snapshot, CONFIG_KEYS.ask.sharingPolicy, [
      "off",
      "server",
      "public",
    ]) ?? "server";
  return {
    askMembersEnabled,
    askSharingPolicy,
    ...features,
  };
};

// A reader is scoped to one authorization pass, including the current manager role.
const memberAskAccess = new WeakMap<GuildReader, Promise<boolean>>();

export async function canAskInServer(
  userId: string,
  guildId: string,
  context?: MeetingAccessContext,
) {
  const reader = await resolveGuildReader(guildId, userId, context);
  if (!reader || !reader.canBrowse) return false;
  if (reader.member.canManage) return true;
  const previous = memberAskAccess.get(reader);
  if (previous) return previous;
  const allowed = resolveAskSettings(guildId).then(
    (settings) => settings.askMembersEnabled,
  );
  memberAskAccess.set(reader, allowed);
  return allowed;
}

export async function resolveAskPrincipal(
  userId: string,
  scope: string,
): Promise<MeetingSearchPrincipal> {
  if (scope !== ALL_MEETINGS)
    return { userId, serverIds: [scope], forAsk: true };
  const context: MeetingAccessContext = new Map();
  const servers = await listMcpServersForUser(userId, context);
  const allowed = await runInBatches(servers, 4, ({ id }) =>
    canAskInServer(userId, id, context),
  );
  const serverIds = servers
    .filter((_, index) => allowed[index])
    .map((server) => server.id);
  return { userId, serverIds, scope: { kind: "all" }, forAsk: true };
}

export async function recentAccountMeetings(userId: string, limit: number) {
  const { serverIds } = await resolveAskPrincipal(userId, ALL_MEETINGS);
  const page = await listMcpMyMeetings({
    userId,
    mode: "accessible",
    range: "all",
    browse: { scope: { kind: "all" }, attendedOnly: false },
    eligibleGuildIds: serverIds,
    limit,
  });
  return page.meetings;
}

// Recheck the actual source, including personal grants, on each read and delivery.
export async function readAccountAskMeeting(
  userId: string,
  ref: MeetingRef,
  context: MeetingAccessContext,
  signal?: AbortSignal,
) {
  const meeting = await getMeetingHistoryRepository().getStrong(
    {
      guildId: ref.serverId,
      channelId_timestamp: ref.id,
    },
    signal,
  );
  if (
    !meeting ||
    meeting.guildId !== ref.serverId ||
    meeting.channelId_timestamp !== ref.id ||
    meeting.archivedAt ||
    meeting.status === "cancelled"
  )
    return;
  if (
    !isPersonalMeeting(meeting) &&
    !(await canAskInServer(userId, ref.serverId, context))
  )
    return;
  try {
    await ensureMcpMeetingAccess({
      guildId: ref.serverId,
      meeting,
      userId,
      accessContext: { accessContext: context, restricted: false },
    });
    return meeting;
  } catch (error) {
    if (error instanceof McpMeetingAccessError && error.code === "forbidden")
      return;
    throw error;
  }
}
