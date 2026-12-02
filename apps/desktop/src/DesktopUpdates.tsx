import { useEffect, useState } from "react";
import { formatError, invoke } from "./desktopBridge";

export function DesktopUpdates({
  recordingBusy,
  isRecording,
  showSettings,
}: {
  recordingBusy: boolean;
  isRecording: boolean;
  showSettings: boolean;
}) {
  const blocked = recordingBusy || isRecording;
  const [updatesEnabled, setUpdatesEnabled] = useState(false);
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const [updateAction, setUpdateAction] = useState<"check" | "install" | null>(
    null,
  );

  useEffect(() => {
    void invoke<boolean>("desktop_updates_enabled")
      .then((enabled) => {
        if (enabled) {
          setUpdatesEnabled(true);
          void checkForUpdates();
        }
      })
      .catch(() => undefined);
  }, []);

  async function checkForUpdates() {
    setUpdateAction("check");
    setUpdateMessage("Checking for updates…");
    try {
      const version = await invoke<string | null>("check_desktop_update");
      setUpdateVersion(version);
      setUpdateMessage(version ? null : "You're up to date.");
    } catch (error) {
      setUpdateMessage(formatError(error, "Couldn't check for updates."));
    } finally {
      setUpdateAction(null);
    }
  }

  async function installUpdate() {
    setUpdateAction("install");
    setUpdateMessage("Downloading and verifying the update…");
    try {
      await invoke("install_desktop_update", { version: updateVersion });
      setUpdateMessage("Restarting Chronote Desktop…");
    } catch (error) {
      setUpdateMessage(formatError(error, "Couldn't install the update."));
    } finally {
      setUpdateAction(null);
    }
  }

  return updatesEnabled && (showSettings || updateVersion) ? (
    <section className="panel settings-panel" aria-label="Desktop updates">
      <h2>Desktop updates</h2>
      {updateVersion ? <p>Version {updateVersion} is available.</p> : null}
      <div className="top-actions">
        <button
          type="button"
          className="secondary-button"
          disabled={updateAction !== null}
          onClick={() => void checkForUpdates()}
        >
          Check for updates
        </button>
        {updateVersion ? (
          <button
            type="button"
            disabled={blocked || updateAction !== null}
            onClick={() => void installUpdate()}
          >
            Install and restart
          </button>
        ) : null}
      </div>
      <p role="status">
        {updateVersion && blocked
          ? "Finish recording or uploading before installing the update."
          : updateMessage}
      </p>
    </section>
  ) : null;
}
