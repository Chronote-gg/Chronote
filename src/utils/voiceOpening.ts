import {
  NetworkingStatusCode,
  VoiceConnectionStatus,
  type VoiceUserData,
} from "@discordjs/voice";
import type { MeetingData } from "../types/meeting-data";
import type { config } from "../services/configService";
import type { VoicePacketTiming } from "./daveLossTiming";

// A generated, single-sender Sandbox control only. Header shapes before the
// map lookup are unauthenticated. They may include padding and never count as loss.
const WINDOW_MS = 60_000;
const RECENT_MS = 1000;
type Status =
  | "observed"
  | "already_mapped"
  | "no_decode"
  | "expired"
  | "overflow"
  | "changed"
  | "transport"
  | "aborted"
  | "unrelated"
  | "unavailable";
type Summary = {
  status: Status;
  observedMs: number;
  mappedMs?: number;
  firstDecodeMs?: number;
  priorHeaders?: number;
  contiguous20?: number;
  markers?: number;
  paddingFlags?: number;
  mappedThroughFirst: number;
  decoded: number;
};
type Header = {
  ssrc: number;
  sequence: number;
  timestamp: number;
  marker: boolean;
};
type Environment = Pick<typeof config, "frontend" | "langfuse" | "discord">;
type Watch = {
  stop: (reason?: Status) => void;
  decode: (user: string, packet?: Header) => void;
};
const active = new WeakMap<MeetingData, Watch>();
const completed = new WeakMap<MeetingData, Summary>();

function enabled(m: MeetingData, env: Environment) {
  return (
    m.meetingContext === "Generated speech calibration" &&
    m.startReason === "manual_command" &&
    !m.isAutoRecording &&
    m.startTriggeredByUserId === m.creator.id &&
    !m.creator.bot &&
    env.frontend.siteUrl === "https://sandbox.chronote.gg" &&
    env.langfuse.tracingEnvironment === "sandbox" &&
    m.guild.client.user.id === env.discord.clientId
  );
}

function consecutive(a: Header | undefined, b: Header) {
  return (
    a &&
    !b.marker &&
    ((a.sequence + 1) & 65535) === b.sequence &&
    (b.timestamp - a.timestamp) >>> 0 === 960
  );
}

function sameHeader(seen: Header | undefined, decoded: Header) {
  return (
    seen?.ssrc === decoded.ssrc &&
    seen.sequence === decoded.sequence &&
    seen.timestamp === decoded.timestamp &&
    seen.marker === decoded.marker
  );
}

function isOpusShape(b: Buffer) {
  return (
    b.length >= 32 &&
    b[0] >>> 6 === 2 &&
    (b[1] & 127) === 120 &&
    b.length >= 32 + 4 * (b[0] & 15) + (b[0] & 16 ? 4 : 0)
  );
}

function singleSource(m: MeetingData) {
  const roster = m.voiceChannel.members;
  return (
    roster.size === 2 &&
    roster.has(m.creator.id) &&
    roster.has(m.guild.client.user.id)
  );
}

function eligible(m: MeetingData) {
  return (
    m.sessionMode === "meeting" &&
    m.captureAudio &&
    m.recordingCapture &&
    !m.finishing &&
    singleSource(m)
  );
}

export function watchVoiceOpening(
  m: MeetingData,
  demoServer: boolean | undefined,
  env: Environment,
) {
  if (!demoServer || !enabled(m, env) || active.has(m) || completed.has(m))
    return;
  const { connection, ownershipSignal } = m;
  if (!ownershipSignal || ownershipSignal.aborted || !eligible(m)) return;
  if (connection.state.status !== VoiceConnectionStatus.Ready) return;
  const { networking } = connection.state;
  if (networking.state.code !== NetworkingStatusCode.Ready) return;
  const { udp } = networking.state;
  const { subscriptions, ssrcMap } = connection.receiver;
  const user = m.creator.id;
  const stream = subscriptions.get(user);
  if (!stream || stream.destroyed) return;
  const started = performance.now();
  const age = () => Math.floor(performance.now() - started);
  const existing = ssrcMap.get(user);
  let mapped = existing?.audioSSRC;
  const result: Summary = {
    status: "no_decode",
    observedMs: 0,
    mappedThroughFirst: 0,
    decoded: 0,
  };
  let first: number | undefined,
    last: Header | undefined,
    through: Header | undefined;
  let prior = 0,
    streak = 0,
    flags = 0,
    markers = 0;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const abort = () => stop("aborted");
  const changed = () => stop("changed");
  const transport = () => stop("transport");
  const stale = () => stop("expired");

  function stop(reason?: Status) {
    if (!active.delete(m)) return;
    clearTimeout(deadline);
    clearTimeout(expiry);
    udp.off("message", observe);
    udp.off("close", transport);
    networking.off("stateChange", verify);
    connection.off("stateChange", verify);
    ssrcMap.off("update", map);
    ssrcMap.off("delete", removed);
    stream?.off("close", changed);
    ownershipSignal?.removeEventListener("abort", abort);
    last = undefined;
    through = undefined;
    result.observedMs = Math.min(age(), WINDOW_MS);
    if (reason) result.status = reason;
    if (result.status !== "observed") {
      delete result.priorHeaders;
      delete result.contiguous20;
      delete result.markers;
      delete result.paddingFlags;
    }
    completed.set(m, result);
  }

  function verify() {
    if (
      connection.state.status !== VoiceConnectionStatus.Ready ||
      connection.state.networking !== networking ||
      networking.state.code !== NetworkingStatusCode.Ready ||
      networking.state.udp !== udp
    )
      transport();
  }

  function live() {
    if (!active.has(m)) return false;
    if (age() >= WINDOW_MS) stop();
    else if (m.finishing || !m.captureAudio || ownershipSignal?.aborted)
      abort();
    else if (subscriptions.get(user) !== stream || stream?.destroyed) changed();
    else if (first !== undefined && age() - first >= RECENT_MS) stale();
    return active.has(m);
  }
  function removed(data: VoiceUserData) {
    if (data.userId === user || data.audioSSRC === mapped) changed();
  }
  function map(old: VoiceUserData | undefined, next: VoiceUserData) {
    if (!live()) return;
    if (old && old.userId !== next.userId) return changed();
    if (next.userId === m.guild.client.user.id) return;
    if (next.userId !== user || !singleSource(m)) return stop("unrelated");
    if (mapped !== undefined) {
      if (mapped !== next.audioSSRC) changed();
      return;
    }
    if (last && last.ssrc !== next.audioSSRC) return stop("unrelated");
    mapped = next.audioSSRC;
    result.mappedMs = age();
  }

  function recent(b: Buffer, ssrc: number) {
    if (first === undefined) {
      first = age();
      expiry = setTimeout(stale, RECENT_MS);
      expiry.unref();
    }
    return {
      ssrc,
      sequence: b.readUInt16BE(2),
      timestamp: b.readUInt32BE(4),
      marker: Boolean(b[1] & 128),
    };
  }

  function observe(b: Buffer) {
    if (!live() || !isOpusShape(b)) return;
    const ssrc = b.readUInt32BE(8);
    if (ssrc === mapped) {
      if (!result.decoded) {
        result.mappedThroughFirst++;
        through = recent(b, ssrc);
      }
      return;
    }
    if (ssrcMap.get(ssrc)?.userId === m.guild.client.user.id) return;
    if (mapped !== undefined || (last && last.ssrc !== ssrc))
      return stop("unrelated");
    if (prior === 64) return stop("overflow");
    const h = recent(b, ssrc);
    prior++;
    flags += Number(Boolean(b[0] & 32));
    markers += Number(h.marker);
    streak = consecutive(last, h) ? streak + 1 : 1;
    last = h;
  }

  function decode(id: string, h?: Header) {
    if (id !== user || !live()) return;
    if (!h || h.ssrc !== mapped || ssrcMap.get(mapped)?.userId !== user)
      return changed();
    if (result.decoded++ > 0) return;
    if (!sameHeader(through, h)) return stop("unavailable");
    through = undefined;
    clearTimeout(expiry);
    first = undefined;
    result.firstDecodeMs = age();
    if (existing) result.status = "already_mapped";
    else if (
      result.mappedMs === undefined ||
      age() - result.mappedMs >= RECENT_MS
    )
      result.status = "expired";
    else {
      result.status = "observed";
      result.priorHeaders = prior;
      result.contiguous20 = consecutive(last, h) ? streak : 0;
      result.paddingFlags = flags;
      result.markers = markers;
    }
    last = undefined;
  }
  const deadline = setTimeout(() => stop(), WINDOW_MS);
  deadline.unref();
  active.set(m, { decode, stop });
  udp.prependListener("message", observe);
  udp.once("close", transport);
  ssrcMap.on("update", map);
  ssrcMap.on("delete", removed);
  connection.on("stateChange", verify);
  networking.on("stateChange", verify);
  stream.once("close", changed);
  ownershipSignal.addEventListener("abort", abort, { once: true });
}

export function recordOpeningDecode(
  meeting: MeetingData,
  user: string,
  packet?: VoicePacketTiming,
) {
  active.get(meeting)?.decode(user, packet);
}

export function finishVoiceOpening(meeting: MeetingData) {
  active.get(meeting)?.stop();
  const result = completed.get(meeting);
  completed.delete(meeting);
  return result;
}
