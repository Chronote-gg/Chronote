import { watchGuildAccess } from "../services/guildAccessWatch";
import { resolveGuildReader } from "../services/guildReaderService";
import express from "express";
import {
  resolveCaptureStatus,
  projectMeetingCapture,
} from "../utils/meetingCaptureNotice";
import {
  persistExplicitMeetingStop,
  runEndMeetingFlow,
} from "../commands/endMeeting";
import { rateLimit } from "express-rate-limit";
import { passThrough } from "../middleware/passThrough";
import { getMeeting } from "../meetings";
import { config } from "../services/configService";
import {
  getActiveMeetingLeaseForGuild,
  isLeaseActive,
  requestMeetingEndViaLease,
} from "../services/meetingLease";
import { ensureManageGuildWithUserToken } from "../services/guildAccessService";
import { ensureUserCanConnectChannel } from "../services/discordPermissionsService";
import {
  buildLiveMeetingMeta,
  resolveLiveMeetingAttendees,
} from "../services/liveMeetingService";
import { buildLiveMeetingTimelineEvents } from "../services/meetingTimelineService";
import type { AuthedProfile } from "../trpc/context";
import type { ActiveMeetingLease } from "../types/db";
import type {
  LiveMeetingInitPayload,
  MeetingLiveDescription,
  LiveMeetingEventsPayload,
  LiveMeetingAttendeesPayload,
  LiveMeetingStatusPayload,
} from "../types/liveMeeting";
import {
  MEETING_END_REASONS,
  MEETING_STATUS,
  resolveMeetingStatus,
} from "../types/meetingLifecycle";
import { resolveServerMeetingArtifactAccess } from "../services/meetingArtifactAccessService";

type LiveMeetingRequest = express.Request<{
  guildId: string;
  meetingId: string;
}>;

const REMOTE_LEASE_REFRESH_MS = 10_000;
const LIVE_MEETING_RATE_LIMIT_WINDOW_MS = 60_000;
const LIVE_MEETING_RATE_LIMIT_MAX = 120;

export function resolveRemoteLeaseStatus(
  lease?: ActiveMeetingLease,
): LiveMeetingStatusPayload["status"] {
  if (!lease) return "unavailable";
  if (!isLeaseActive(lease)) {
    return lease.status &&
      ["complete", "cancelled", "interrupted", "failed"].includes(lease.status)
      ? lease.status
      : "unavailable";
  }

  return lease.status ?? MEETING_STATUS.IN_PROGRESS;
}

function hasEndedStream(status: LiveMeetingStatusPayload["status"]) {
  return (
    status === MEETING_STATUS.COMPLETE ||
    status === MEETING_STATUS.CANCELLED ||
    status === MEETING_STATUS.INTERRUPTED ||
    status === MEETING_STATUS.FAILED ||
    status === "unavailable"
  );
}

function resolveRemoteEndedAt(
  status: LiveMeetingStatusPayload["status"],
  lease?: ActiveMeetingLease | null,
) {
  if (["interrupted", "failed", "unavailable"].includes(status))
    return undefined;
  return lease?.endedAt;
}

function activeDescription(
  status: LiveMeetingStatusPayload["status"],
  preview?: MeetingLiveDescription | null,
) {
  return status === MEETING_STATUS.IN_PROGRESS
    ? (preview ?? undefined)
    : undefined;
}

function createDescriptionEmitter(
  sendEvent: (event: string, data: unknown) => void,
  initial?: MeetingLiveDescription,
) {
  let last = JSON.stringify(initial ?? null);
  return (
    status: LiveMeetingStatusPayload["status"],
    description?: MeetingLiveDescription | null,
  ) => {
    const preview = activeDescription(status, description) ?? null;
    const key = JSON.stringify(preview);
    if (key === last) return;
    last = key;
    sendEvent("description", preview);
  };
}

async function authorizeLiveManager(
  req: LiveMeetingRequest,
  res: express.Response,
  user: AuthedProfile,
) {
  const { guildId } = req.params;
  const allowed = await ensureManageGuildWithUserToken(
    user.accessToken,
    guildId,
    { userId: user.id, session: req.session },
  );
  const current = allowed && (await resolveGuildReader(guildId, user.id));
  if (current === null) {
    res.status(429).json({ error: "Discord rate limited. Please retry." });
    return false;
  }
  if (!current || !current.canBrowse || !current.member.canManage) {
    res.status(403).json({ error: "Manage Server permission required" });
    return false;
  }
  return true;
}

async function liveManagerTarget(
  req: LiveMeetingRequest,
  res: express.Response,
) {
  const user = req.user as AuthedProfile;
  if (!(await authorizeLiveManager(req, res, user))) return;
  const { guildId, meetingId } = req.params;
  const meeting = getMeeting(guildId);
  if (meeting?.meetingId === meetingId) return { user, meeting };
  const lease = await getActiveMeetingLeaseForGuild(guildId);
  if (lease?.meetingId === meetingId) return { user, lease };
  res.status(404).json({ error: "Meeting not found" });
}

async function streamChannelPermission(
  guildId: string,
  userId: string,
  channelId: string,
) {
  const reader = await resolveGuildReader(guildId, userId);
  if (!reader || !reader.canBrowse) return reader === null ? null : false;
  const channels = await reader.channels();
  if (!channels) return null;
  const { roles, roleIds, authority } = reader.member;
  if (authority) return channels.some((c) => c.id === channelId);
  return ensureUserCanConnectChannel({
    guildId,
    userId,
    channelId,
    snapshot: { channels, roles, roleIds },
  });
}

async function authorizeStream(
  req: LiveMeetingRequest,
  res: express.Response,
  user: AuthedProfile,
  targetVoiceChannelId: string,
) {
  const { guildId } = req.params;
  const canConnect = await streamChannelPermission(
    guildId,
    user.id,
    targetVoiceChannelId,
  );
  if (!canConnect) {
    if (!res.headersSent) {
      if (canConnect === null)
        res.status(429).json({ error: "Discord rate limited. Please retry." });
      else res.status(403).json({ error: "Channel access required" });
    }
    return false;
  }
  const artifacts = await resolveServerMeetingArtifactAccess(guildId);
  if (!artifacts.transcriptAccessEnabled) {
    if (!res.headersSent)
      res.status(403).json({
        error: "Transcript access is disabled for this server.",
        code: "transcript_access_disabled",
      });
    return false;
  }
  return true;
}

async function openStreamAccess(
  req: LiveMeetingRequest,
  res: express.Response,
  user: AuthedProfile,
  targetVoiceChannelId: string,
) {
  const access = watchGuildAccess(req.params.guildId, () =>
    authorizeStream(req, res, user, targetVoiceChannelId),
  );
  res.once("close", access.close);
  if (await access.allowed()) return access;
  access.close();
  if (!res.headersSent && !res.destroyed)
    res.status(403).json({ error: "Live meeting unavailable" });
  return null;
}

export function registerLiveMeetingRoutes(app: express.Express) {
  const liveMeetingRateLimiter = config.mock.enabled
    ? passThrough
    : rateLimit({
        windowMs: LIVE_MEETING_RATE_LIMIT_WINDOW_MS,
        limit: LIVE_MEETING_RATE_LIMIT_MAX,
        standardHeaders: "draft-7",
        legacyHeaders: false,
        message: "Too many live meeting requests, please try again later.",
      });

  app.get(
    "/api/live/:guildId/:meetingId/status",
    liveMeetingRateLimiter,
    requireAuth,
    async (req: LiveMeetingRequest, res): Promise<void> => {
      const target = await liveManagerTarget(req, res);
      if (!target) return;
      const { meeting, lease } = target;
      if (lease) {
        const remoteStatus = resolveRemoteLeaseStatus(lease);
        res.json({
          status: remoteStatus,
          endedAt: ["interrupted", "failed", "unavailable"].includes(
            remoteStatus,
          )
            ? undefined
            : lease.endedAt,
          startReason: lease.startReason,
          startTriggeredByUserId: lease.startTriggeredByUserId,
          autoRecordRule: lease.autoRecordRule,
          endReason: lease.endReason,
          endTriggeredByUserId:
            lease.endTriggeredByUserId ?? lease.endRequestedByUserId,
          cancellationReason: lease.cancellationReason,
        });
        return;
      }
      const status = resolveCaptureStatus({
        capture: meeting.recordingCaptureState,
        status: resolveMeetingStatus({
          cancelled: meeting.cancelled,
          finished: meeting.finished,
          finishing: meeting.finishing,
        }),
      });
      res.json({
        status,
        ...projectMeetingCapture({
          capture: meeting.recordingCaptureState,
          processing: meeting.processing,
        }),
        endedAt:
          meeting.recordingCaptureState?.kind === "interrupted"
            ? (meeting.recordingCaptureState.endedAt ?? undefined)
            : meeting.endTime?.toISOString(),
        startReason: meeting.startReason,
        startTriggeredByUserId: meeting.startTriggeredByUserId,
        autoRecordRule: meeting.autoRecordRule,
        endReason: meeting.endReason,
        endTriggeredByUserId: meeting.endTriggeredByUserId,
        cancellationReason: meeting.cancellationReason,
      });
    },
  );

  app.post(
    "/api/live/:guildId/:meetingId/end",
    liveMeetingRateLimiter,
    requireAuth,
    async (req: LiveMeetingRequest, res): Promise<void> => {
      const target = await liveManagerTarget(req, res);
      if (!target) return;
      const { user, meeting, lease } = target;
      const { guildId, meetingId } = req.params;
      if (lease) {
        if (!isLeaseActive(lease)) {
          res.status(404).json({ error: "Meeting not found" });
          return;
        }
        const queued = await requestMeetingEndViaLease(
          guildId,
          meetingId,
          user.id,
        );
        if (!queued) {
          res.status(409).json({ error: "Meeting end request was rejected." });
          return;
        }
        res.json({ status: "accepted" });
        return;
      }
      try {
        await persistExplicitMeetingStop(meeting, MEETING_END_REASONS.WEB_UI);
      } catch {
        res.status(409).json({
          error: "Meeting stop could not be confirmed. Please retry.",
        });
        return;
      }
      if (meeting.finishing || meeting.finished || meeting.cancelled) {
        res.status(409).json({ error: "Meeting is already ending." });
        return;
      }
      meeting.endReason = MEETING_END_REASONS.WEB_UI;
      meeting.endTriggeredByUserId = user.id;
      await runEndMeetingFlow({ meeting, suppressionPersisted: true });
      res.json({ status: "ok" });
    },
  );

  app.get(
    "/api/live/:guildId/:meetingId/stream",
    liveMeetingRateLimiter,
    requireAuth,
    async (req: LiveMeetingRequest, res): Promise<void> => {
      const user = req.user as AuthedProfile;
      const { guildId, meetingId } = req.params;
      const localMeeting = getMeeting(guildId);
      const meeting =
        localMeeting && localMeeting.meetingId === meetingId
          ? localMeeting
          : undefined;
      const fallbackLease = meeting
        ? undefined
        : await getActiveMeetingLeaseForGuild(guildId);
      if (
        !meeting &&
        (!fallbackLease || fallbackLease.meetingId !== meetingId)
      ) {
        res.status(404).json({ error: "Meeting not found" });
        return;
      }
      const targetVoiceChannelId = meeting
        ? meeting.voiceChannel.id
        : fallbackLease!.voiceChannelId;
      const access = await openStreamAccess(
        req,
        res,
        user,
        targetVoiceChannelId,
      );
      if (!access) return;

      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "private, no-store, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.flushHeaders();
      req.socket.setTimeout(0);

      let previousEvents = new Map<string, string>();
      let lastAttendeesKey = "";
      let lastStatus: LiveMeetingStatusPayload["status"] | null = null;
      let cachedRemoteLease = fallbackLease;
      let nextRemoteLeaseReadAtMs = Date.now();

      const sendEvent = (event: string, data: unknown) => {
        res.write(`event: ${event}\n`);
        res.write(`data: ${JSON.stringify(data)}\n\n`);
      };

      const emitEvents = (
        events: ReturnType<typeof buildLiveMeetingTimelineEvents>,
      ) => {
        const currentEvents = new Map(
          events.map((event) => [event.id, JSON.stringify(event)]),
        );
        const fresh = events.filter(
          (event) =>
            previousEvents.get(event.id) !== currentEvents.get(event.id),
        );
        const removedEventIds = [...previousEvents.keys()].filter(
          (id) => !currentEvents.has(id),
        );
        previousEvents = currentEvents;
        if (fresh.length === 0 && removedEventIds.length === 0) return;
        const payload: LiveMeetingEventsPayload = {
          events: fresh,
          removedEventIds,
        };
        sendEvent("events", payload);
      };

      const emitAttendees = () => {
        if (!meeting) {
          const payload: LiveMeetingAttendeesPayload = { attendees: [] };
          sendEvent("attendees", payload);
          return;
        }
        const attendees = Array.from(meeting.attendance);
        const key = attendees.join("|");
        if (key === lastAttendeesKey) return;
        lastAttendeesKey = key;
        const payload: LiveMeetingAttendeesPayload = {
          attendees: resolveLiveMeetingAttendees(meeting),
        };
        sendEvent("attendees", payload);
      };

      const initPayload: LiveMeetingInitPayload = meeting
        ? {
            meeting: buildLiveMeetingMeta(meeting),
            events: [],
          }
        : {
            meeting: {
              guildId,
              meetingId,
              channelId: fallbackLease!.voiceChannelId,
              channelName: fallbackLease!.voiceChannelName ?? "Voice Channel",
              startedAt: fallbackLease!.createdAt,
              isAutoRecording: fallbackLease!.isAutoRecording,
              status: resolveRemoteLeaseStatus(fallbackLease!),
              attendees: [],
              liveDescription: activeDescription(
                resolveRemoteLeaseStatus(fallbackLease!),
                fallbackLease!.liveDescription,
              ),
            },
            events: [],
          };
      const endedOnConnect = hasEndedStream(initPayload.meeting.status);
      if (endedOnConnect) {
        sendEvent("init", {
          ...initPayload,
          meeting: {
            ...initPayload.meeting,
            attendees: [],
            liveDescription: undefined,
          },
        });
        res.end();
        return;
      }
      if (meeting) {
        const initialEvents = buildLiveMeetingTimelineEvents(meeting);
        for (const event of initialEvents) {
          previousEvents.set(event.id, JSON.stringify(event));
        }
        initPayload.events = initialEvents;
      }
      sendEvent("init", initPayload);
      emitAttendees();
      lastStatus = initPayload.meeting.status;
      const emitDescription = createDescriptionEmitter(
        sendEvent,
        initPayload.meeting.liveDescription,
      );

      const resolveRemoteMeetingStatus = async () => {
        if (Date.now() >= nextRemoteLeaseReadAtMs) {
          cachedRemoteLease = await getActiveMeetingLeaseForGuild(guildId);
          nextRemoteLeaseReadAtMs = Date.now() + REMOTE_LEASE_REFRESH_MS;
        }
        const active =
          cachedRemoteLease &&
          cachedRemoteLease.meetingId === meetingId &&
          isLeaseActive(cachedRemoteLease);

        if (active && cachedRemoteLease) {
          const leaseRemainingMs =
            cachedRemoteLease.leaseExpiresAt * 1000 - Date.now();
          if (leaseRemainingMs <= REMOTE_LEASE_REFRESH_MS) {
            nextRemoteLeaseReadAtMs = Date.now();
          }
        }

        if (!cachedRemoteLease || cachedRemoteLease.meetingId !== meetingId) {
          return "unavailable";
        }
        return resolveRemoteLeaseStatus(cachedRemoteLease);
      };

      const tick = async () => {
        try {
          let nextStatus: LiveMeetingStatusPayload["status"];
          let endedAt: string | undefined;
          let description: MeetingLiveDescription | null | undefined;
          if (meeting) {
            description = meeting.liveDescription;
            nextStatus = resolveCaptureStatus({
              capture: meeting.recordingCaptureState,
              status: resolveMeetingStatus({
                cancelled: meeting.cancelled,
                finished: meeting.finished,
                finishing: meeting.finishing,
              }),
            });
            endedAt =
              meeting.recordingCaptureState?.kind === "interrupted"
                ? (meeting.recordingCaptureState.endedAt ?? undefined)
                : meeting.endTime?.toISOString();
          } else {
            nextStatus = await resolveRemoteMeetingStatus();
            description = cachedRemoteLease?.liveDescription;
            endedAt = resolveRemoteEndedAt(nextStatus, cachedRemoteLease);
          }

          if (!access.current()) {
            cleanup();
            return;
          }
          if (meeting && !hasEndedStream(nextStatus)) {
            emitEvents(buildLiveMeetingTimelineEvents(meeting));
            emitAttendees();
          }
          emitDescription(nextStatus, description);

          if (nextStatus !== lastStatus) {
            lastStatus = nextStatus;
            const payload: LiveMeetingStatusPayload = {
              status: nextStatus,
              endedAt,
              ...(meeting
                ? projectMeetingCapture({
                    capture: meeting.recordingCaptureState,
                    processing: meeting.processing,
                  })
                : {}),
            };
            sendEvent("status", payload);
          }
          if (hasEndedStream(nextStatus)) cleanup();
        } catch (error) {
          console.error("Live meeting stream tick failed", {
            guildId,
            meetingId,
            error,
          });
        }
      };

      let tickInProgress = false;

      const runTick = async () => {
        if (tickInProgress) {
          return;
        }
        tickInProgress = true;
        try {
          if (!(await access.allowed())) {
            cleanup();
            return;
          }
          await tick();
        } finally {
          tickInProgress = false;
        }
      };

      const interval = setInterval(() => {
        void runTick();
      }, 2000);
      const ping = setInterval(() => {
        res.write(": ping\n\n");
      }, 15000);

      const cleanup = () => {
        access.close();
        clearInterval(interval);
        clearInterval(ping);
        res.end();
      };

      res.once("close", cleanup);
    },
  );
}

const requireAuth: express.RequestHandler = (req, res, next): void => {
  if (req.isAuthenticated?.()) {
    next();
    return;
  }
  res.status(401).json({ error: "Not authenticated" });
};
