import { useEffect, useState, type MouseEvent } from "react";
import type { ActionChannel } from "../../../src/types/desktopActions";
import { formatError, invoke } from "./desktopBridge";

export type DesktopUser = {
  id: string;
  username: string;
  avatar?: string | null;
  scopes: string[];
};

type Permission = "playback" | "edit" | ActionChannel;
type Approval = "sign-in" | Permission;
type PendingApproval = { requestId: string; kind: Approval };

type LoginResult = {
  user: DesktopUser;
  sessionPersisted: boolean;
  persistenceWarning?: string;
};

export type Endpoints = { api: string; portal: string };

const defaults: Endpoints = {
  api:
    import.meta.env.VITE_DESKTOP_API_BASE_URL ||
    (import.meta.env.DEV ? "http://127.0.0.1:3001" : "https://api.chronote.gg"),
  portal:
    import.meta.env.VITE_DESKTOP_PORTAL_BASE_URL ||
    (import.meta.env.DEV ? "http://127.0.0.1:5173" : "https://chronote.gg"),
};

export function useSession() {
  const [endpoints, setEndpoints] = useState(defaults);
  const [user, setUser] = useState<DesktopUser | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingApproval | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const apiBaseUrl = endpoints.api;

  useEffect(() => {
    let current = true;
    setRestoring(true);
    setUser(null);
    setWarning(null);
    void invoke<DesktopUser | null>("get_session", { apiBaseUrl })
      .then((account) => {
        if (current) setUser(account);
      })
      .catch(() => {
        if (current)
          setWarning(
            "Your saved sign-in could not be opened. Sign in again to continue.",
          );
      })
      .finally(() => {
        if (current) setRestoring(false);
      });
    return () => {
      current = false;
    };
  }, [apiBaseUrl]);

  async function connect(consent?: { userId: string; permission: Permission }) {
    if (busy) return;
    const requestId = crypto.randomUUID();
    setPending({ requestId, kind: consent?.permission ?? "sign-in" });
    setBusy(true);
    setWarning(null);
    try {
      const result = await invoke<LoginResult>("login", {
        requestId,
        apiBaseUrl,
        consent,
      });
      setUser(result.user);
      if (!result.sessionPersisted)
        setWarning(
          "Signed in for this session only. Windows could not save your sign-in.",
        );
    } catch (err) {
      if (err !== "desktop_login_cancelled")
        setWarning(formatError(err, "Sign-in failed. Try again."));
    } finally {
      setPending(null);
      setBusy(false);
    }
  }

  async function cancelApproval(kind: Approval) {
    if (pending?.kind !== kind) return;
    try {
      await invoke("cancel_login", { requestId: pending.requestId });
    } catch {
      setWarning(
        "Couldn’t cancel the request. Return to the browser tab to cancel it.",
      );
    }
  }

  async function logout() {
    setBusy(true);
    setWarning(null);
    try {
      await invoke("logout", { apiBaseUrl });
      setUser(null);
    } catch (err) {
      setWarning(formatError(err, "Sign-out failed. Try again."));
    } finally {
      setBusy(false);
    }
  }

  function changeEndpoints(next: Endpoints) {
    if (next.api !== endpoints.api) {
      setRestoring(true);
      setUser(null);
    }
    setEndpoints(next);
  }

  function follow(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    const url = event.currentTarget.href;
    void invoke("open_external_url", { url }).catch(() =>
      setWarning("Could not open your browser. Copy the link and try again."),
    );
  }
  return {
    endpoints,
    changeEndpoints,
    user,
    restoring,
    busy,
    warning,
    setWarning,
    waiting: pending?.kind,
    cancelApproval,
    login: () => connect(),
    approve: (permission: ActionChannel) =>
      user ? connect({ userId: user.id, permission }) : Promise.resolve(),
    connectPlayback: () =>
      user
        ? connect({ userId: user.id, permission: "playback" })
        : Promise.resolve(),
    connectEdits: () =>
      user
        ? connect({ userId: user.id, permission: "edit" })
        : Promise.resolve(),
    logout,
    follow,
  };
}
export type Session = ReturnType<typeof useSession>;
