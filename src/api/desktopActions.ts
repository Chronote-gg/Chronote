import type { Response } from "express";
import { TRPCError } from "@trpc/server";
import { isDiscordRateLimitedError } from "../services/discordRateLimitError";
import { McpMeetingAccessError } from "../services/mcpMeetingErrors";
import { runRuntimeApiOperation } from "../services/runtimeApiOperationService";
import { MeetingSearchError } from "../types/meetingSearch";
import {
  askAction,
  chatSharingAction,
  sharingAction,
  correctionAction,
  type ActionChannel,
} from "../types/desktopActions";
import type { DesktopActor } from "./desktopAccess";
import { desktopAsk, desktopChatSharing } from "./desktopAsk";
import { desktopSharing } from "./desktopSharing";
import { desktopCorrections } from "./desktopCorrections";

const invalid = () => new TRPCError({ code: "BAD_REQUEST" });

function perform(actor: DesktopActor, channel: ActionChannel, body: unknown) {
  switch (channel) {
    case "ask": {
      const input = askAction.safeParse(body);
      if (!input.success) throw invalid();
      return desktopAsk(actor, input.data);
    }
    case "chats": {
      const input = chatSharingAction.safeParse(body);
      if (!input.success) throw invalid();
      return desktopChatSharing(actor, input.data);
    }
    case "sharing": {
      const input = sharingAction.safeParse(body);
      if (!input.success) throw invalid();
      return runRuntimeApiOperation("desktop.sharing", (op) =>
        desktopSharing(actor, input.data, op),
      );
    }
    case "corrections": {
      const input = correctionAction.safeParse(body);
      if (!input.success) throw invalid();
      return runRuntimeApiOperation("desktop.corrections", (op) =>
        desktopCorrections(actor, input.data, op),
      );
    }
  }
}

function problem(error: unknown): [number, string] {
  if (isDiscordRateLimitedError(error)) return [429, "rate_limited"];
  if (error instanceof McpMeetingAccessError) {
    return error.code === "rate_limited"
      ? [429, "rate_limited"]
      : [404, "meeting_unavailable"];
  }
  if (error instanceof MeetingSearchError && error.code === "not_available")
    return [404, "meeting_unavailable"];
  if (error instanceof TRPCError) {
    switch (error.code) {
      case "BAD_REQUEST":
        return [400, "invalid_request"];
      case "TOO_MANY_REQUESTS":
        return [429, "rate_limited"];
      case "FORBIDDEN":
        return [403, "not_allowed"];
      case "NOT_FOUND":
        return [404, "meeting_unavailable"];
      case "CONFLICT":
        return [409, "meeting_changed"];
    }
  }
  return [503, "action_unconfirmed"];
}

export async function serveDesktopAction(
  res: Response,
  actor: DesktopActor,
  channel: ActionChannel,
  body: unknown,
) {
  res.set("Cache-Control", "private, no-store");
  try {
    res.json(await perform(actor, channel, body));
  } catch (error) {
    const [status, code] = problem(error);
    res.status(status).json({ error: code });
  }
}
