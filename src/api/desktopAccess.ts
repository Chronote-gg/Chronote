import { TRPCError } from "@trpc/server";
import { readMeetingForUpdate } from "../services/meetingUpdateService";
import { ensureMcpMeetingAccess } from "../services/mcpMeetingAccess";
import type { DesktopAccessTokenInfo } from "../types/desktopAuth";
import type { DesktopMeetingKey } from "../types/desktopMeetings";
export type DesktopActor = Pick<DesktopAccessTokenInfo, "userId" | "username">;
export function unavailable(): never {
  throw new TRPCError({ code: "NOT_FOUND" });
}
export function changed(): never {
  throw new TRPCError({ code: "CONFLICT" });
}
export function denied(): never {
  throw new TRPCError({ code: "FORBIDDEN" });
}
export async function accessibleMeeting(
  userId: string,
  key: DesktopMeetingKey,
  signal: AbortSignal,
) {
  const meeting = await readMeetingForUpdate(
    { guildId: key.serverId, channelId_timestamp: key.id },
    signal,
  );
  if (!meeting || meeting.guildId !== key.serverId) return unavailable();
  await ensureMcpMeetingAccess({
    userId,
    guildId: key.serverId,
    meeting,
    restricted: false,
  });
  return meeting;
}
