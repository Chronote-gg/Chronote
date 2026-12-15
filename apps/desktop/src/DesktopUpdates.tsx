import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { formatError, invoke } from "./desktopBridge";

type Update =
  | { state: "disabled" }
  | { state: "available"; version: string }
  | { state: "checking" | "installing" | "status"; message: string };

export function useDesktopUpdates() {
  const [update, setUpdate] = useState<Update>({ state: "disabled" });
  const [showBanner, setShowBanner] = useState(false);

  async function check(onLaunch = false) {
    setUpdate({ state: "checking", message: "Checking for updates…" });
    try {
      const version = await invoke<string | null>("check_desktop_update");
      if (version) {
        setUpdate({ state: "available", version });
        if (onLaunch) setShowBanner(true);
      } else {
        setUpdate({ state: "status", message: "You're up to date." });
      }
    } catch (error) {
      setUpdate({
        state: "status",
        message: formatError(error, "Couldn't check for updates."),
      });
    }
  }

  useEffect(() => {
    let current = true;
    void invoke<boolean>("desktop_updates_enabled")
      .then((enabled) => {
        if (enabled && current) void check(true);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);

  async function install() {
    if (update.state !== "available") return;
    setShowBanner(true);
    setUpdate({
      state: "installing",
      message: "Downloading and verifying the update…",
    });
    try {
      await invoke("install_desktop_update", { version: update.version });
      setUpdate({
        state: "installing",
        message: "Restarting Chronote Desktop…",
      });
    } catch (error) {
      setUpdate({
        state: "status",
        message: formatError(error, "Couldn't install the update."),
      });
    }
  }

  return {
    update,
    showBanner,
    dismiss: () => setShowBanner(false),
    check,
    install,
  };
}

export function DesktopUpdates({
  updates,
  blocked,
  target,
}: {
  updates: ReturnType<typeof useDesktopUpdates>;
  blocked: boolean;
  target: HTMLDivElement | null;
}) {
  const { update, showBanner, dismiss, check, install } = updates;
  if (update.state === "disabled" || (!target && !showBanner)) return null;
  const pending = update.state === "checking" || update.state === "installing";
  const available = update.state === "available";
  const panel = (
    <section
      className="panel settings-panel"
      aria-label="Desktop updates"
      data-busy={blocked}
    >
      <h2>Desktop updates</h2>
      {available ? <p>Version {update.version} is available.</p> : null}
      <div className="top-actions">
        <button
          type="button"
          className="secondary-button"
          disabled={pending}
          onClick={() => void check()}
        >
          Check for updates
        </button>
        {!target && !pending ? (
          <button type="button" className="secondary-button" onClick={dismiss}>
            {available ? "Later" : "Dismiss"}
          </button>
        ) : null}
        {available ? (
          <button
            type="button"
            disabled={blocked}
            onClick={() => void install()}
          >
            Install and restart
          </button>
        ) : null}
      </div>
      <p role="status">
        {available
          ? blocked
            ? "Finish recording or uploading before installing the update."
            : null
          : update.message}
      </p>
    </section>
  );
  return target ? createPortal(panel, target) : panel;
}
