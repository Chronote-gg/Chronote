import { useEffect, useRef, type ReactNode } from "react";
import { IconLock } from "@tabler/icons-react";
import type { ActionChannel } from "../../../src/types/desktopActions";
import { requiredScope } from "./actions";
import { ApprovalButton } from "./StudioParts";
import type { Session } from "./session";
import "./actions.css";

const consent = {
  ask: {
    title: "Use Ask in Desktop",
    detail:
      "Ask about server meetings, stop a reply, rate answers or read shared chats. Rename, archive or export your own conversations.",
  },
  chats: {
    title: "Share an Ask conversation",
    detail:
      "Manage links to your own chats. You’ll choose who can read this conversation and review the change before a link becomes available.",
  },
  sharing: {
    title: "Manage sharing in Desktop",
    detail:
      "See personal recipients and change who has access. For server meetings, you can manage links where your server allows it.",
  },
  corrections: {
    title: "Correct notes in Desktop",
    detail:
      "Generate a proposal and review it here. Applying a correction updates the saved notes and can update existing posts.",
  },
};

function Request({
  session,
  channel,
}: {
  session: Session;
  channel: ActionChannel;
}) {
  const latest = useRef(session);
  useEffect(() => {
    latest.current = session;
  }, [session]);
  useEffect(
    () => () => {
      void latest.current.cancelApproval(channel);
    },
    [channel],
  );
  return (
    <section className="action-consent" aria-label="Desktop permission">
      <span className="tool-symbol">
        <IconLock aria-hidden />
      </span>
      <h1>{consent[channel].title}</h1>
      <p>{consent[channel].detail}</p>
      <p>
        Approve access in your browser with the same account. You’ll return here
        before anything is sent or changed.
      </p>
      <div className="row wrap">
        <ApprovalButton session={session} kind={channel} />
      </div>
    </section>
  );
}
export function ActionConsent({
  channel,
  session,
  children,
}: {
  channel: ActionChannel;
  session: Session;
  children: ReactNode;
}) {
  return session.user?.scopes.includes(requiredScope[channel]) ? (
    <>{children}</>
  ) : (
    <div className="scroll permission-space">
      <Request session={session} channel={channel} />
    </div>
  );
}
