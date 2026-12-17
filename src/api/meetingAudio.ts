import type { Express, Request, Response } from "express";
import { pipeline } from "node:stream/promises";
import { createContext } from "../trpc/context";
import { checkUserMeetingAccess } from "../services/meetingAccessService";
import { getMeetingHistoryService } from "../services/meetingHistoryService";
import { resolveMeetingArtifactAccess } from "../services/meetingArtifactAccessService";
import {
  getStoredObjectMetadata,
  openAudioBody,
} from "../services/storageService";
import { isPersonalMeeting } from "../utils/meetingOwnership";
import { auditMeetingAccess } from "../services/meetingAccessAudit";
import { watchGuildAccess } from "../services/guildAccessWatch";

type AudioRequest = Request<{ guildId: string; meetingId: string }>;
type AudioRef = { key: string; version?: number };
const MAX_RANGE_BYTES = 4 * 1024 * 1024;
function audioRange(req: AudioRequest, length: number) {
  const ranges = req.range(length);
  if (!ranges) return { start: 0, end: length - 1, partial: false };
  if (
    ranges === -1 ||
    ranges === -2 ||
    ranges.type !== "bytes" ||
    ranges.length !== 1
  )
    return;
  const { start, end } = ranges[0];
  return {
    start,
    end: Math.min(end, start + MAX_RANGE_BYTES - 1),
    partial: true,
  };
}

async function readAudio(req: AudioRequest, userId: string) {
  const { guildId, meetingId } = req.params;
  const meeting = await getMeetingHistoryService(guildId, meetingId);
  if (
    !meeting?.audioS3Key ||
    isPersonalMeeting(meeting) ||
    meeting.guildId !== guildId ||
    meeting.channelId_timestamp !== meetingId
  )
    return;
  const decision = await checkUserMeetingAccess({
    purpose: "direct",
    guildId,
    userId,
    meeting,
  });
  if (decision.allowed === null) return null;
  if (
    !decision.allowed ||
    !(await resolveMeetingArtifactAccess(meeting)).audioAccessEnabled
  )
    return;
  return {
    key: meeting.audioS3Key,
    version: meeting.accessVersion,
    via: decision.via,
  };
}

async function sendAudio(
  req: AudioRequest,
  res: Response,
  ref: AudioRef,
  signal: AbortSignal,
  current: () => Promise<boolean>,
) {
  const meta = await getStoredObjectMetadata(ref.key, signal);
  const size = meta?.contentLength;
  if (!size) return res.sendStatus(404);
  const range = audioRange(req, size);
  if (!range) {
    res.setHeader("Content-Range", "bytes */" + size);
    return res.sendStatus(416);
  }
  const { start, end, partial } = range;
  const body = await openAudioBody(ref.key, range, signal);
  if (!body) return res.sendStatus(404);
  if (signal.aborted || !(await current())) {
    body.destroy();
    return res.sendStatus(404);
  }
  res.status(partial ? 206 : 200);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader(
    "Content-Type",
    meta.contentType?.startsWith("audio/") ? meta.contentType : "audio/mpeg",
  );
  res.setHeader("Content-Length", end - start + 1);
  if (partial)
    res.setHeader("Content-Range", "bytes " + start + "-" + end + "/" + size);
  await pipeline(
    body,
    async function* (chunks) {
      for await (const chunk of chunks) {
        if (!(await current())) throw new Error("Media access expired");
        yield chunk;
      }
    },
    res,
    { signal },
  );
}

async function streamAudio(req: AudioRequest, res: Response) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const { user } = createContext({ req, res });
  if (!user?.accessToken) return res.sendStatus(401);
  const { guildId, meetingId } = req.params;
  const controller = new AbortController();
  res.once("close", () => controller.abort());
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(120_000),
  ]);
  const state: {
    ref?: NonNullable<Awaited<ReturnType<typeof readAudio>>>;
    unknown?: boolean;
  } = {};
  const access = watchGuildAccess(guildId, async () => {
    const next = await readAudio(req, user.id);
    if (!next) {
      state.unknown = next === null;
      return false;
    }
    state.ref ??= next;
    return next.key === state.ref.key && next.version === state.ref.version;
  });
  try {
    if (!(await access.allowed()) || !state.ref)
      return res.sendStatus(state.unknown ? 503 : 404);
    const ref = state.ref;
    await sendAudio(req, res, ref, signal, access.allowed);
    if (res.statusCode === 206 || res.statusCode === 200)
      auditMeetingAccess({
        action: "audio",
        outcome: "allow",
        actor: user.id,
        guildId,
        resource: meetingId,
        version: ref.version,
        via: ref.via,
      });
  } catch {
    if (res.headersSent) res.destroy();
    else if (!res.destroyed) res.sendStatus(503);
  } finally {
    access.close();
    controller.abort();
  }
}

export function registerMeetingAudio(app: Express) {
  app.get("/api/meetings/:guildId/:meetingId/audio", streamAudio);
}
