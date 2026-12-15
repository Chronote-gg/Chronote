import { parsePortalMeetingLink } from "../../../src/frontend/utils/portalLinks";
import {
  displayDate,
  isLive,
  matchesMeeting,
  sameMeeting,
  type Library,
  type Meeting,
  type MeetingKey,
} from "./library";

export type Destination = {
  key: MeetingKey;
  title: string;
  subtitle: string;
  live: boolean;
  personal?: boolean;
  eventId?: string;
};

type Matches = {
  rows: Destination[];
  message?: string;
  call?: LinkedCall;
};

function choice(m: Meeting, eventId?: string): Destination {
  const location = m.personal ? "Personal" : m.serverName;
  return {
    key: { serverId: m.serverId, id: m.id },
    title: m.title,
    personal: m.personal,
    live: isLive(m.status),
    subtitle:
      location +
      " · " +
      displayDate(m.timestamp) +
      (eventId ? " · Linked line" : ""),
    eventId,
  };
}

const invalid: Matches = {
  rows: [],
  message:
    "Paste a meeting link from this Chronote workspace. Public share links open in your browser.",
};

export type LinkedCall = {
  serverId: string;
  meetingId: string;
  path: string;
};

export function meetingForCall(meetings: Meeting[], call: LinkedCall) {
  return meetings.find(
    (m) =>
      !m.personal &&
      m.serverId === call.serverId &&
      m.meetingId === call.meetingId,
  );
}

function activeCall(url: URL, meetings: Meeting[]): Matches {
  const parts = url.pathname.split("/");
  if (parts.length !== 4) return invalid;
  const serverId = decodeURIComponent(parts[2]);
  const meetingId = decodeURIComponent(parts[3]);
  if (!validPart(serverId) || !validPart(meetingId)) return invalid;
  const call = {
    serverId,
    meetingId,
    path:
      "/live/" +
      encodeURIComponent(serverId) +
      "/" +
      encodeURIComponent(meetingId),
  };
  const item = meetingForCall(meetings, call);
  return item ? { rows: [choice(item)] } : { rows: [], call };
}

function validPart(part: string) {
  return (
    part.length > 0 &&
    part.length <= 256 &&
    part !== "." &&
    part !== ".." &&
    !part.includes("/") &&
    !part.includes("\\")
  );
}

function fromLink(value: string, portal: string, meetings: Meeting[]): Matches {
  const origin = new URL(portal).origin;
  const url = new URL(value);
  if (url.origin !== origin || url.username || url.password || url.hash)
    return invalid;
  if (url.pathname.startsWith("/live/")) return activeCall(url, meetings);
  const parsed = parsePortalMeetingLink(url.href, origin);
  if (!parsed || !validPart(parsed.serverId) || !validPart(parsed.meetingId))
    return invalid;
  const key = { serverId: parsed.serverId, id: parsed.meetingId };
  const eventId = parsed.eventId || undefined;
  const known = meetings.find((m) => sameMeeting(key, m));
  if (known) return { rows: [choice(known, eventId)] };
  return {
    rows: [
      {
        key,
        eventId,
        live: false,
        title: eventId ? "Open linked transcript line" : "Open linked meeting",
        subtitle: "Chronote will check your access when you open it.",
      },
    ],
  };
}

export const looksLikeLink = (text: string) =>
  text.includes("://") || text.trimStart().startsWith("/");

export function destinations(
  input: string,
  portal: string,
  library: Library,
): Matches {
  const value = input.trim();
  const { recent, page } = library;
  const meetings = recent.concat(
    page.meetings.filter((m) => !recent.some((other) => sameMeeting(m, other))),
  );
  if (looksLikeLink(value)) {
    try {
      return fromLink(value, portal, meetings);
    } catch {
      return invalid;
    }
  }
  const query = value.toLocaleLowerCase();
  const matches = query
    ? meetings.filter((m) => matchesMeeting(m, query))
    : meetings;
  return {
    rows: matches.slice(0, 8).map((m) => choice(m)),
    message: library.loading
      ? "Loading meetings…"
      : "No matches in loaded meetings. Try a different name or paste a Chronote meeting link.",
  };
}
