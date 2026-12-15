import { useLayoutEffect, useRef, useState } from "react";
import {
  IconAlertCircle,
  IconCheck,
  IconClock,
  IconMessageCircleQuestion,
  IconShare,
  IconSparkles,
  IconX,
} from "@tabler/icons-react";
import type {
  DesktopDelivery,
  DesktopMeetingDetails,
  DesktopServer,
} from "../../../src/types/desktopMeetings";
import type { CorrectionReceipt } from "../../../src/types/desktopActions";
import type { LibraryAccount, MeetingKey } from "./library";
import type { Session } from "./session";
import { BackButton } from "./StudioParts";
import { Sharing } from "./Sharing";
import { Corrections } from "./Corrections";
import { ActionConsent } from "./ActionConsent";
import "./meetingActions.css";

export type Panel = "sharing" | "corrections";
export type ActionProps = {
  openAsk?: (title: string) => void;
  fromAsk?: boolean;
  servers?: DesktopServer[];
};
type ToolProps = ActionProps & {
  meeting: DesktopMeetingDetails;
  open: (action: Panel) => void;
};
export const supportsSharing = (meeting: DesktopMeetingDetails) =>
  Boolean(
    meeting.actionsAvailable &&
    (!meeting.personal || meeting.personalShares) &&
    ["complete", "interrupted"].includes(meeting.status),
  );
export function MeetingTools({ meeting, openAsk, open }: ToolProps) {
  const ask = meeting.askLinkAvailable && !meeting.personal && openAsk;
  return (
    <div
      className="meeting-tools row"
      role="group"
      aria-label="Meeting actions"
    >
      {ask ? (
        <button
          className="quiet ask-shortcut"
          title="Ask about this meeting"
          aria-label="Ask about this meeting"
          onClick={() => ask(meeting.title)}
        >
          <IconMessageCircleQuestion />
          <span>Ask</span>
        </button>
      ) : null}
      {meeting.notesVersion &&
      meeting.notes.trim() &&
      (!meeting.personal || meeting.edit) ? (
        <button
          className="quiet"
          title="Suggest a correction"
          aria-label="Suggest a correction"
          onClick={() => open("corrections")}
        >
          <IconSparkles />
          <span>Suggest a correction</span>
        </button>
      ) : null}
      <button
        className="quiet"
        title="Share meeting"
        aria-label="Share meeting"
        onClick={() => open("sharing")}
      >
        <IconShare />
        <span>Share</span>
      </button>
    </div>
  );
}

type PanelProps = ActionProps & {
  channel: Panel;
  session: Session;
  account: LibraryAccount;
  item: MeetingKey;
  meeting: DesktopMeetingDetails;
  path: string;
  close: (reload: boolean, receipt?: CorrectionReceipt) => void;
};
export function MeetingPanel({
  channel,
  meeting,
  path,
  account,
  item,
  session,
  servers,
  close,
}: PanelProps) {
  const [changed, setChanged] = useState(false);
  const [writing, setWriting] = useState(false);
  const surface = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    surface.current?.querySelector<HTMLButtonElement>(".back")?.focus();
  }, []);
  return (
    <section
      ref={surface}
      className="action-frame"
      aria-label={channel === "corrections" ? "Correct notes" : "Sharing"}
    >
      <div className="row action-top">
        <BackButton
          label="Back to meeting"
          disabled={writing}
          back={() => close(changed)}
        />
        <span className="context-label" title={meeting.title}>
          {meeting.title}
        </span>
      </div>
      <ActionConsent channel={channel} session={session}>
        {channel === "sharing" ? (
          <Sharing
            account={account}
            item={item}
            origin={session.endpoints.portal}
            servers={servers ?? []}
            path={path}
            transcript={meeting.transcriptEnabled}
            writing={(active) => {
              if (active) setChanged(true);
              setWriting(active);
            }}
          />
        ) : (
          <Corrections
            meeting={meeting}
            item={item}
            account={account}
            writing={setWriting}
            finish={(receipt) => close(true, receipt)}
          />
        )}
      </ActionConsent>
    </section>
  );
}
const deliveryCopy = {
  unpublished: "Notes saved.",
  synced: "Notes saved and Discord updated.",
  pending: "Notes saved. The Discord update is pending.",
  uncertain: "Notes saved. Chronote couldn’t confirm the Discord update.",
  blocked: "Notes saved. The Discord update is blocked.",
  held: "Notes saved. The Discord update is on hold.",
  stale: "Notes saved. You’re viewing an older version.",
  newer: "Notes saved. This meeting has since been updated.",
} satisfies Record<DesktopDelivery["status"] | "stale" | "newer", string>;

function receiptStatus(saved: DesktopDelivery, latest?: DesktopDelivery) {
  if (!latest) return saved.status;
  if (latest.desiredRevision < saved.desiredRevision) return "stale";
  if (latest.desiredRevision > saved.desiredRevision) return "newer";
  return latest.status;
}

export function SavedNotice({
  receipt,
  latest,
  refresh,
  dismiss,
}: {
  receipt: CorrectionReceipt;
  latest?: DesktopDelivery;
  refresh: () => void;
  dismiss: () => void;
}) {
  const status = receiptStatus(receipt.delivery, latest);
  const done = ["synced", "unpublished", "newer"].includes(status);
  const Icon = done
    ? IconCheck
    : status === "pending"
      ? IconClock
      : IconAlertCircle;
  return (
    <div
      className={"action-success saved-notice" + (done ? "" : " waiting")}
      role="status"
    >
      <Icon aria-hidden />
      <span>
        {deliveryCopy[status]}
        {!done && latest ? (
          <button className="inline-recheck" onClick={refresh}>
            {status === "stale" ? "Reload notes" : "Check again"}
          </button>
        ) : null}
      </span>
      <button
        className="icon"
        aria-label="Dismiss confirmation"
        onClick={dismiss}
      >
        <IconX />
      </button>
    </div>
  );
}
