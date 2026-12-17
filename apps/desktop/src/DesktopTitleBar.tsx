import type { MouseEvent } from "react";
import chronoteIconSrc from "../src-tauri/icons/64x64.png";
import { invoke } from "./desktopBridge";

const INTERACTIVE_SELECTOR = "button, input, select, textarea, a";

function startWindowDrag(event: MouseEvent<HTMLElement>) {
  if (event.button !== 0) return;
  const target = event.target;
  if (target instanceof Element && target.closest(INTERACTIVE_SELECTOR)) {
    return;
  }
  void invoke("start_window_drag").catch(() => undefined);
}

type DesktopTitleBarProps = {
  user: { username: string } | null;
  busy: boolean;
  isRecording: boolean;
  showSettings: boolean;
  onToggleSettings: () => void;
  logout: () => void;
  runWindowCommand: (command: string) => void;
};

export function DesktopTitleBar({
  user,
  busy,
  isRecording,
  showSettings,
  onToggleSettings,
  logout,
  runWindowCommand,
}: DesktopTitleBarProps) {
  const statusLabel = isRecording ? "Recording" : user ? "Ready" : "Signed out";

  const disabled = busy || isRecording;
  return (
    <header className="desktop-titlebar" onMouseDown={startWindowDrag}>
      <div className="titlebar-brand">
        <img
          src={chronoteIconSrc}
          alt=""
          className="titlebar-icon"
          draggable={false}
        />
        <div className="titlebar-copy">
          <strong>
            Chronote<span className="titlebar-platform"> Desktop</span>
          </strong>
          <span>{statusLabel}</span>
        </div>
      </div>
      <div className="top-actions" aria-label="Application actions">
        {user ? (
          <span className="account-label">Signed in as {user.username}</span>
        ) : null}
        <button
          type="button"
          className="secondary-button"
          onClick={onToggleSettings}
          disabled={disabled}
        >
          {showSettings ? "Hide settings" : "Settings"}
        </button>
        {user ? (
          <button
            type="button"
            className="secondary-button"
            onClick={logout}
            disabled={disabled}
          >
            Sign out
          </button>
        ) : null}
      </div>
      <div className="window-controls" aria-label="Window controls">
        <button
          type="button"
          className="window-control"
          aria-label="Minimize window"
          title="Minimize"
          onClick={() => runWindowCommand("minimize_window")}
        >
          <svg aria-hidden="true" viewBox="0 0 16 16">
            <path d="M3 8h10" />
          </svg>
        </button>
        <button
          type="button"
          className="window-control"
          aria-label="Maximize or restore window"
          title="Maximize or restore"
          onClick={() => runWindowCommand("toggle_maximize_window")}
        >
          <svg aria-hidden="true" viewBox="0 0 16 16">
            <rect x="3" y="3" width="10" height="10" />
          </svg>
        </button>
        <button
          type="button"
          className="window-control window-control-close"
          aria-label="Close window"
          title="Close"
          onClick={() => runWindowCommand("close_window")}
        >
          <svg aria-hidden="true" viewBox="0 0 16 16">
            <path d="M3 3l10 10M13 3 3 13" />
          </svg>
        </button>
      </div>
    </header>
  );
}
