import { useState } from "react";
import { IconLogout, IconRefresh } from "@tabler/icons-react";
import type { AudioSettings } from "./useAudio";
import { SourcePickers } from "./SourcePickers";
import type { Session } from "./session";
import { Dialog, PortalLink } from "./StudioParts";

export function DesktopSettings({
  audio,
  session,
  close,
  locked,
  updateRef,
}: {
  updateRef: (node: HTMLDivElement | null) => void;
  audio: AudioSettings;
  session: Session;
  close: () => void;
  locked: boolean;
}) {
  const [portal, setPortal] = useState(session.endpoints.portal);
  const [api, setApi] = useState(session.endpoints.api);
  const [invalid, setInvalid] = useState(false);
  function save() {
    const trim = (value: string) => value.trim().replace(/\/+$/, "");
    const next = { api: trim(api), portal: trim(portal) };
    const allowed = (value: string) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return (
        (url.protocol === "https:" || url.protocol === "http:") &&
        !url.username &&
        !url.password &&
        url.origin === value
      );
    };
    if (!allowed(next.api) || !allowed(next.portal)) {
      setInvalid(true);
      return;
    }
    session.changeEndpoints(next);
    close();
  }
  return (
    <Dialog title="Settings" close={close}>
      <div className="row setting-heading">
        <h3>Audio sources</h3>
        <button
          className="quiet push"
          onClick={audio.refresh}
          disabled={locked || !audio.loaded}
        >
          <IconRefresh />
          Refresh
        </button>
      </div>
      <SourcePickers audio={audio} locked={locked} settings />
      {audio.error ? <p className="error">{audio.error}</p> : null}
      {session.user ? (
        <div className="setting-block">
          <h3>Account</h3>
          <div className="row wrap">
            <PortalLink session={session} path="/portal/settings">
              Personal settings
            </PortalLink>
            <button
              className="quiet push"
              disabled={locked}
              onClick={() => {
                close();
                void session.logout();
              }}
            >
              <IconLogout />
              Sign out
            </button>
          </div>
        </div>
      ) : null}
      <div ref={updateRef} />
      <details className="setting-block">
        <summary>Connection settings</summary>
        <p>
          Use only a server you trust. Changing the API disconnects this
          session.
        </p>
        <div className="settings-grid">
          <label>
            API base URL
            <input
              value={api}
              onChange={(e) => setApi(e.currentTarget.value)}
              disabled={locked}
            />
          </label>
          <label>
            Portal base URL
            <input
              value={portal}
              onChange={(e) => setPortal(e.currentTarget.value)}
              disabled={locked}
            />
          </label>
        </div>
        {invalid ? (
          <p role="alert">Use a full http or https origin without a path.</p>
        ) : null}
        <button className="secondary-button" onClick={save} disabled={locked}>
          Apply connection
        </button>
      </details>
      <div className="row setting-actions">
        <button className="primary push" onClick={close}>
          Done
        </button>
      </div>
    </Dialog>
  );
}
