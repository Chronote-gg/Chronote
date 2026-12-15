import { useEffect, useRef, useState } from "react";
import { IconCheck } from "@tabler/icons-react";
import type {
  ActionRequests,
  SharingState,
} from "../../../src/types/desktopActions";
import type { DesktopServer } from "../../../src/types/desktopMeetings";
import {
  actionError,
  declined,
  readWhileMounted,
  share,
  uncertain,
} from "./actions";
import { Recipients } from "./Recipients";
import { ShareLink } from "./ShareLink";
import type { LibraryAccount, MeetingKey } from "./library";
import "./sharing.css";

export type EditorControls = {
  item: MeetingKey;
  busy: boolean;
  begin: (phase: "review" | "edit") => void;
  save: (request: Exclude<ActionRequests["sharing"], { kind: "read" }>) => void;
};
type Props = {
  account: LibraryAccount;
  item: MeetingKey;
  servers: DesktopServer[];
  origin: string;
  path: string;
  transcript: boolean;
  writing: (active: boolean) => void;
};
type Problem = { detail: string; reload: boolean };
function problem(reason: unknown, writing: boolean): Problem {
  if (declined(reason))
    return {
      detail:
        "Sharing is unavailable. Only the owner or someone with permission to manage this meeting can change access.",
      reload: true,
    };
  if (reason === "meeting_changed")
    return {
      detail:
        "Sharing changed elsewhere. Reload the current access list before making another change.",
      reload: true,
    };
  if (writing && uncertain(reason))
    return {
      detail:
        "We couldn’t confirm the change. Reload sharing to check what was saved before trying again.",
      reload: true,
    };
  return {
    detail: actionError(
      reason,
      "Couldn’t reach Chronote. Check your connection and try again.",
    ),
    reload: !writing,
  };
}

export function Sharing({
  account,
  item,
  servers,
  origin,
  path,
  transcript,
  writing,
}: Props) {
  const [state, setState] = useState<SharingState>();
  const [error, setError] = useState<Problem>();
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const [saved, setSaved] = useState("");
  const frame = useRef<HTMLDivElement>(null);
  const { id, serverId } = item;
  useEffect(() => {
    setState(undefined);
    setError(undefined);
    setSaved("");
    return readWhileMounted(
      () => share(account, { kind: "read", serverId, id }),
      setState,
      (reason) => setError(problem(reason, false)),
    );
  }, [account, serverId, id, revision]);
  async function save(request: Parameters<EditorControls["save"]>[0]) {
    if (busy) return;
    setBusy(true);
    writing(true);
    setError(undefined);
    setSaved("");
    try {
      const updated = await share(account, request);
      setState(updated);
      setSaved(
        request.kind === "rotate"
          ? "New link ready. The old link no longer works."
          : "Sharing saved.",
      );
    } catch (reason) {
      setError(problem(reason, true));
    } finally {
      writing(false);
      setBusy(false);
      frame.current?.scrollTo({ top: 0 });
    }
  }
  function begin(phase: "review" | "edit") {
    setError(undefined);
    setSaved("");
    if (phase === "review") frame.current?.scrollTo({ top: 0 });
  }
  const controls = { item, busy, save, begin };
  return (
    <div className="action-surface scroll" ref={frame}>
      <section className="action-form" aria-label="Meeting sharing">
        <h1>Share meeting</h1>
        {error ? (
          <div role="alert" className="action-failure">
            {error.detail}
            {error.reload ? (
              <button
                className="secondary-button"
                onClick={() => refresh((n) => n + 1)}
              >
                Reload sharing
              </button>
            ) : null}
          </div>
        ) : null}
        {saved ? (
          <p role="status" className="action-success">
            <IconCheck aria-hidden />
            {saved}
          </p>
        ) : null}
        {error?.reload ? null : state?.kind === "personal" ? (
          <Recipients
            key={state.revision}
            {...controls}
            state={state}
            servers={servers}
            url={origin + path}
          />
        ) : state?.kind === "server" ? (
          <ShareLink
            key={state.shareId}
            {...controls}
            state={state}
            origin={origin}
            transcript={transcript}
          />
        ) : (
          <p role="status" className="action-hint">
            Checking who can open this meeting…
          </p>
        )}
      </section>
    </div>
  );
}
