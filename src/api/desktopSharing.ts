import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { ensureManageGuildWithBotFresh } from "../services/guildAccessService";
import { assertMcpGuildMembership } from "../services/mcpMeetingAccess";
import { updateMeetingAccessGrantsService } from "../services/meetingHistoryService";
import {
  ensureUserCanShareMeeting,
  ensureSharingAllowed,
  resolveMeetingSharePolicy,
  type MeetingSharePolicy,
} from "../services/meetingShareManagement";
import {
  getMeetingShareStateForMeetingService,
  setMeetingShareVisibilityService,
  type MeetingShareState,
} from "../services/meetingShareService";
import {
  buildPersonalAccessGrants,
  ensurePersonalMeetingOwner,
} from "../services/personalMeetingShares";
import type { RuntimeApiOperation } from "../services/runtimeApiOperationService";
import type { MeetingAccessGrant, MeetingHistory } from "../types/db";
import type {
  ActionRequests,
  SharingState,
  PersonalRecipients,
  ServerLink,
} from "../types/desktopActions";
import { isRestrictedGuildMeeting } from "../utils/meetingVisibility";
import { isPersonalMeeting } from "../utils/meetingOwnership";
import {
  accessibleMeeting,
  changed,
  unavailable,
  type DesktopActor,
} from "./desktopAccess";

type Request = ActionRequests["sharing"];
function recipients(grants: MeetingAccessGrant[] = []): PersonalRecipients {
  const userIds: string[] = [],
    guildIds: string[] = [];
  const hash = createHash("sha256");
  for (const grant of grants) {
    const id = grant.targetType === "user" ? grant.userId : grant.guildId;
    if (grant.targetType === "user") userIds.push(id);
    else guildIds.push(id);
    hash.update(
      JSON.stringify([
        grant.targetType,
        id,
        grant.role,
        grant.sharedAt,
        grant.sharedByUserId,
      ]),
    );
  }
  return {
    kind: "personal",
    userIds,
    guildIds,
    revision: hash.digest("base64url"),
  };
}

async function personalSharing(
  userId: string,
  meeting: MeetingHistory,
  input: Request,
  op: RuntimeApiOperation,
) {
  ensurePersonalMeetingOwner({ meeting, userId });
  const current = recipients(meeting.accessGrants);
  if (input.kind === "read") return current;
  if (input.kind !== "grants") throw new TRPCError({ code: "BAD_REQUEST" });
  if (input.revision !== current.revision) return changed();
  const accessGrants = buildPersonalAccessGrants({
    ...input,
    sharedByUserId: userId,
    existing: meeting.accessGrants,
  });
  const ok = await op.mutate(() =>
    updateMeetingAccessGrantsService({
      guildId: input.serverId,
      channelId_timestamp: input.id,
      accessGrants,
      expectedGrants: meeting.accessGrants ?? null,
    }),
  );
  if (!ok) return changed();
  return recipients(accessGrants);
}
function displayLink(
  policy: MeetingSharePolicy,
  state: MeetingShareState,
  accessVersion = 0,
): ServerLink {
  return {
    kind: "server",
    policy,
    visibility: state.visibility,
    shareId: state.shareId ?? null,
    accessVersion,
  };
}

function nextVisibility(
  input: Extract<Request, { kind: "rotate" | "visibility" }>,
  policy: MeetingSharePolicy,
  current: MeetingShareState,
) {
  if (input.kind === "rotate") {
    if (current.visibility === "private") return changed();
    return policy === "public" ? current.visibility : "server";
  }
  if (input.visibility === "public" && !input.acknowledgePublic)
    throw new TRPCError({ code: "BAD_REQUEST" });
  return input.visibility;
}

async function serverSharing(
  actor: DesktopActor,
  meeting: MeetingHistory,
  input: Request,
  op: RuntimeApiOperation,
) {
  if (isRestrictedGuildMeeting(meeting)) return unavailable();
  if (input.kind === "grants") throw new TRPCError({ code: "BAD_REQUEST" });
  const { serverId: guildId, id: meetingId } = input;
  const { userId } = actor;
  await assertMcpGuildMembership(guildId, userId);
  const manageGuild =
    meeting.meetingCreatorId === userId
      ? false
      : await ensureManageGuildWithBotFresh(guildId, userId);
  await ensureUserCanShareMeeting({ guildId, userId, meeting, manageGuild });
  const key = { guildId, meetingId, accessVersion: meeting.accessVersion };
  const [{ meetingSharingPolicy: policy }, current] = await op.read(() =>
    Promise.all([
      resolveMeetingSharePolicy(guildId),
      getMeetingShareStateForMeetingService(key),
    ]),
  );
  const link = displayLink(policy, current, meeting.accessVersion);
  if (input.kind === "read") return link;
  if (
    link.accessVersion !== input.accessVersion ||
    link.shareId !== input.expectedShareId
  )
    return changed();
  const visibility = nextVisibility(input, policy, current);
  ensureSharingAllowed(policy, visibility);
  const updated = await op.mutate(() =>
    setMeetingShareVisibilityService({
      ...key,
      visibility,
      expectedShareId: input.expectedShareId,
      sharedByUserId: userId,
      sharedByTag: actor.username ?? userId,
      forceRotate: input.kind === "rotate",
    }),
  );
  return displayLink(policy, updated, meeting.accessVersion);
}

export async function desktopSharing(
  actor: DesktopActor,
  input: Request,
  op: RuntimeApiOperation,
): Promise<SharingState> {
  const meeting = await op.read(() =>
    accessibleMeeting(actor.userId, input, op.signal),
  );
  return isPersonalMeeting(meeting)
    ? personalSharing(actor.userId, meeting, input, op)
    : serverSharing(actor, meeting, input, op);
}
