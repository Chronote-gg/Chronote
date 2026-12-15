import { useEffect, useState } from "react";
import { IconSubtitles, IconX } from "@tabler/icons-react";
import type { DesktopTurn } from "../../../src/types/desktopMeetings";
import { invoke } from "./desktopBridge";
import { Dialog } from "./StudioParts";
import { mergeTurns } from "./Transcript";
import "./captions.css";

type Snapshot = {
  status: "off" | "starting" | "live" | "partial" | "unavailable";
  revision: number;
  events: DesktopTurn[];
};
type Action = { startedAt: string; enabled: boolean };
type View = {
  startedAt: string;
  status: Snapshot["status"] | "unknown";
  events: DesktopTurn[];
};
export type LocalPreview = ReturnType<typeof useLocalCaptions>;

export function useLocalCaptions(startedAt?: string) {
  const [state, setState] = useState<View>();
  const [request, setRequest] = useState<Action>();
  const view = state?.startedAt === startedAt ? state : undefined;
  useEffect(() => {
    setState(undefined);
    if (!startedAt) return;
    const id = startedAt;
    let current = true;
    let after = 0;
    let previousStatus: Snapshot["status"] | undefined;
    let events: DesktopTurn[] = [];
    let timer: number | undefined;
    async function read(enabled?: boolean) {
      try {
        const next = await invoke<Snapshot>("local_captions", {
          startedAt: id,
          enabled,
          after,
        });
        if (!current) return;
        if (after !== next.revision || previousStatus !== next.status) {
          events = next.status === "off" ? [] : mergeTurns(events, next.events);
          after = next.revision;
          previousStatus = next.status;
          setState({ startedAt: id, status: next.status, events });
        }
        if (next.status === "off" || next.status === "unavailable") return;
      } catch {
        if (!current) return;
        setState({ startedAt: id, status: "unknown", events });
        return;
      }
      timer = window.setTimeout(() => void read(), 750);
    }
    void read(request?.startedAt === id ? request.enabled : undefined);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [startedAt, request]);
  const status = view?.status;
  const enabled =
    status === "starting" || status === "live" || status === "partial";
  function toggle(on: boolean) {
    if (startedAt) setRequest({ startedAt, enabled: on });
  }
  return { status, enabled, events: view?.events ?? [], toggle };
}

export function CaptionControl({
  preview,
  resetTab,
}: {
  preview: LocalPreview;
  resetTab: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { status, enabled, toggle } = preview;
  if (!status) return null;
  if (status === "unavailable" || status === "unknown") return null;
  const name = enabled ? "Turn off captions" : "Show captions";
  function switchCaptions() {
    setOpen(false);
    resetTab();
    toggle(!enabled);
  }
  return (
    <>
      <button
        className="caption-toggle push"
        type="button"
        aria-label={enabled ? "Local draft, turn off captions" : name}
        title={name}
        aria-pressed={enabled}
        onClick={() => setOpen(true)}
      >
        <IconSubtitles />
        <span>{enabled ? "Local draft" : "Show captions"}</span>
      </button>
      {open ? (
        <Dialog
          title={enabled ? "Turn off captions?" : "Show live captions?"}
          close={() => setOpen(false)}
        >
          <div className="caption-consent">
            {enabled ? (
              <p>
                This clears the draft from the window. Your recording continues.
              </p>
            ) : (
              <>
                <p>
                  Windows will listen to the two recording tracks on this PC
                  using English (US) speech recognition. You’ll see Me and
                  System/Other. The draft can miss words.
                </p>
                <p>
                  Captions disappear when you turn them off or stop recording.
                  Audio still uploads to Chronote for your final transcript and
                  notes.
                </p>
              </>
            )}
            <div className="row wrap">
              <button className="quiet" onClick={() => setOpen(false)}>
                {enabled ? "Keep captions" : "Cancel"}
              </button>
              <button className="primary push" onClick={switchCaptions}>
                {enabled ? "Turn off and clear" : "Turn on captions"}
              </button>
            </div>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}

export function CaptionNotice({ preview }: { preview: LocalPreview }) {
  const { status, toggle } = preview;
  if (status === "partial")
    return (
      <p role="status" className="caption-warning">
        Some captions were skipped while this PC was busy. Recording continues.
      </p>
    );
  if (status !== "unavailable" && status !== "unknown") return null;
  const problem =
    status === "unavailable"
      ? "Local captions couldn’t start. Check that Windows speech recognition for English (US) is installed."
      : "Can’t check local captions. Turn them off and try again.";
  return (
    <div role="status" className="caption-warning row">
      <span>{problem} Your recording continues.</span>
      <button
        className="icon push"
        aria-label="Clear local captions"
        onClick={() => toggle(false)}
      >
        <IconX />
      </button>
    </div>
  );
}
