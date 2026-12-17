import { createHash } from "node:crypto";
import type { MeetingReaders } from "../utils/meetingVisibility";
import type {
  ServerAccessPolicy,
  VoiceChannelReaders,
} from "./serverAccessPolicy";
import type { MeetingAccessDecision } from "./meetingAccessService";

type Audience = ServerAccessPolicy | VoiceChannelReaders | MeetingReaders;
type ReadVia = Extract<MeetingAccessDecision, { allowed: true }>["via"];
export type AuditAction =
  | "policy"
  | "channel_readers"
  | "meeting_readers"
  | "share_create"
  | "share_rotate"
  | "share_revoke"
  | "share_open"
  | "share_transcript"
  | "search_passage"
  | "read_check"
  | "result"
  | "detail"
  | "transcript"
  | "audio"
  | "ask_source";
type Event = {
  action: AuditAction;
  outcome: "allow" | "deny" | "unknown" | "saved" | "conflict";
  actor: string;
  guildId: string;
  resource?: string;
  version?: number;
  policyRevision?: number;
  channelRevision?: number;
  via?: ReadVia;
  roleId?: string;
  before?: Audience;
  after?: Audience;
};

function fingerprint(id?: string) {
  if (!id) return;
  return createHash("sha256")
    .update("meeting-access-v1\0" + id)
    .digest("base64url")
    .slice(0, 22);
}
function audienceFields(value?: Audience) {
  if (!value) return;
  if ("portal" in value) {
    return {
      revision: value.revision,
      attendees: value.attendees,
      portal: describe(value.portal),
      channelAccess: describe(value.channelAccess),
    };
  }
  if ("userIds" in value)
    return {
      mode: value.mode,
      people: value.userIds.map(fingerprint),
      roles: value.roleIds.map(fingerprint),
    };
  return { revision: value.revision, roles: value.roleIds.map(fingerprint) };
}

function describe(
  value: ServerAccessPolicy["portal"] | ServerAccessPolicy["channelAccess"],
) {
  return value.mode === "roles"
    ? { mode: value.mode, roles: value.roleIds.map(fingerprint) }
    : { mode: value.mode };
}

// The private application log is the only sink. Project fields explicitly so a
// wider caller object can never include content, a share ID or a signed URL.
export function auditMeetingAccess(event: Event) {
  console.info(
    JSON.stringify({
      event: "meeting_access",
      at: new Date().toISOString(),
      action: event.action,
      outcome: event.outcome,
      actor: fingerprint(event.actor),
      server: fingerprint(event.guildId),
      resource: fingerprint(event.resource),
      role: fingerprint(event.roleId),
      via: event.via,
      version: event.version,
      policyRevision: event.policyRevision,
      channelRevision: event.channelRevision,
      before: audienceFields(event.before),
      after: audienceFields(event.after),
    }),
  );
}
