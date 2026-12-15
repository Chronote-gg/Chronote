import type {
  ActionChannel,
  ActionRequests,
  AskResponses,
  AskThread,
  CorrectionResponses,
  SharingState,
} from "../../../src/types/desktopActions";
import type { LibraryAccount } from "./library";
import { invoke } from "./desktopBridge";
export const requiredScope = {
  ask: "ask:write",
  chats: "ask_shares:write",
  sharing: "meeting_shares:write",
  corrections: "notes_corrections:write",
} satisfies Record<ActionChannel, string>;

function send<T>(
  account: LibraryAccount,
  channel: ActionChannel,
  request: ActionRequests[ActionChannel],
) {
  const { apiBaseUrl, userId } = account;
  return invoke<T>("desktop_action", {
    apiBaseUrl,
    userId,
    channel,
    request,
  }).catch((reason: unknown) => {
    if (reason === "invalid_token") account.deny(reason);
    throw reason;
  });
}
export function ask<K extends keyof AskResponses>(
  account: LibraryAccount,
  request: ActionRequests["ask"] & { kind: K },
) {
  return send<AskResponses[K]>(account, "ask", request);
}
export function shareChat(
  account: LibraryAccount,
  request: ActionRequests["chats"],
) {
  return send<AskThread>(account, "chats", request);
}
export function share(
  account: LibraryAccount,
  request: ActionRequests["sharing"],
) {
  return send<SharingState>(account, "sharing", request);
}
export function correct<K extends keyof CorrectionResponses>(
  account: LibraryAccount,
  request: ActionRequests["corrections"] & { kind: K },
) {
  return send<CorrectionResponses[K]>(account, "corrections", request);
}

/** Skip obsolete reads when a panel is immediately remounted, and ignore late results. */
export function readWhileMounted<T>(
  read: () => Promise<T>,
  ready: (value: T) => void,
  failed: (reason: unknown) => void,
  settled?: () => void,
) {
  let active = true;
  async function load() {
    if (!active) return;
    try {
      const value = await read();
      if (active) ready(value);
    } catch (reason) {
      if (active) failed(reason);
    } finally {
      if (active) settled?.();
    }
  }
  queueMicrotask(() => void load());
  return () => {
    active = false;
  };
}

export function actionError(reason: unknown, fallback: string) {
  switch (reason) {
    case "invalid_token":
    case "insufficient_scope":
      return "Reconnect with the same Chronote account to restore access.";
    case "rate_limited":
      return "Too many requests. Wait a moment and try again.";
    case "invalid_request":
      return "Check the details and try again.";
    default:
      return fallback;
  }
}
export const declined = (reason: unknown) =>
  reason === "not_allowed" || reason === "meeting_unavailable";
export function uncertain(reason: unknown) {
  return (
    !declined(reason) &&
    ![
      "invalid_token",
      "insufficient_scope",
      "rate_limited",
      "invalid_request",
      "meeting_changed",
    ].some((code) => code === reason)
  );
}
