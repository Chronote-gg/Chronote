import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  IconCheck,
  IconArrowLeft,
  IconCopy,
  IconExternalLink,
  IconLink,
  IconX,
} from "@tabler/icons-react";
import type { Session } from "./session";
import type { ActionChannel } from "../../../src/types/desktopActions";
const approvalLabels = {
  playback: "Allow playback",
  edit: "Allow changes",
  ask: "Allow Ask",
  chats: "Allow chat sharing",
  sharing: "Allow sharing",
  corrections: "Allow corrections",
};

export function ApprovalButton({
  session,
  kind,
}: {
  session: Session;
  kind: "playback" | "edit" | ActionChannel;
}) {
  const waiting = session.waiting === kind;
  function request() {
    if (kind === "edit") return session.connectEdits();
    if (kind === "playback") return session.connectPlayback();
    return session.approve(kind);
  }
  const label = approvalLabels[kind];
  return (
    <>
      {waiting ? (
        <span className="message" role="status">
          Waiting for your browser…
        </span>
      ) : null}
      <button
        className={waiting ? "secondary-button push" : "primary push"}
        disabled={session.busy && !waiting}
        onClick={waiting ? () => void session.cancelApproval(kind) : request}
      >
        {waiting ? "Cancel request" : label}
      </button>
    </>
  );
}

export function BackButton({
  back,
  label = "My meetings",
  disabled,
}: {
  back: () => void;
  disabled?: boolean;
  label?: string;
}) {
  const control = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const button = control.current;
    function shortcut(event: KeyboardEvent) {
      if (
        event.key !== "ArrowLeft" ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.isComposing ||
        event.defaultPrevented
      )
        return;
      event.preventDefault();
      if (
        event.repeat ||
        document.querySelector("dialog[open]") ||
        button?.closest("[inert]")
      )
        return;
      button?.click();
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, []);
  return (
    <button
      ref={control}
      className="quiet back"
      disabled={disabled}
      onClick={back}
      title={
        (label === "My meetings" ? "Back to meetings" : label) + " (Alt+Left)"
      }
      aria-keyshortcuts="Alt+ArrowLeft"
    >
      <IconArrowLeft />
      {label}
    </button>
  );
}

export function PortalLink({
  session,
  path,
  children,
  className = "",
  label,
}: {
  session: Session;
  path: string;
  children: ReactNode;
  className?: string;
  label?: string;
}) {
  return (
    <a
      className={"portal-link " + className}
      href={session.endpoints.portal + path}
      aria-label={label}
      onClick={session.follow}
      target="_blank"
      rel="noreferrer"
    >
      {children}
      <IconExternalLink size={15} aria-hidden="true" />
    </a>
  );
}

export function CopyButton({
  value,
  label,
  copiedLabel = "Copied",
  time,
  tabIndex,
}: {
  value: string;
  label: string;
  copiedLabel?: string;
  time?: string;
  tabIndex?: number;
}) {
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2400);
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setManual(true);
    }
  }
  const Icon = copied ? IconCheck : time ? IconLink : IconCopy;
  return (
    <>
      <button
        className={time ? "moment-link" : "quiet"}
        title={time ? label : undefined}
        aria-label={time ? (copied ? "Copied" : label) : undefined}
        tabIndex={tabIndex}
        onClick={copy}
      >
        <Icon aria-hidden="true" />
        <span aria-live="polite">{copied ? copiedLabel : (time ?? label)}</span>
      </button>
      {manual ? (
        <Dialog title={label} close={() => setManual(false)}>
          <p>Clipboard access is off. Select the text and press Ctrl+C.</p>
          <textarea
            readOnly
            className="manual-copy"
            aria-label="Text to copy"
            value={value}
            onFocus={(event) => event.currentTarget.select()}
          />
        </Dialog>
      ) : null}
    </>
  );
}

export function Dialog({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Close before React detaches the dialog so the browser can restore focus.
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <header className="row">
        <h2>{title}</h2>
        <button className="icon push" aria-label="Close dialog" onClick={close}>
          <IconX />
        </button>
      </header>
      {children}
    </dialog>
  );
}

export function Tabs<T extends string>({
  options,
  value,
  select,
  children,
}: {
  options: readonly T[];
  value: T;
  select: (tab: T) => void;
  children?: ReactNode;
}) {
  return (
    <div className="tabs">
      {options.map((tab) => (
        <button
          key={tab}
          aria-pressed={value === tab}
          onClick={() => select(tab)}
        >
          {tab}
        </button>
      ))}
      {children}
    </div>
  );
}

export function Notice({
  children,
  close,
}: {
  children: ReactNode;
  close?: () => void;
}) {
  return (
    <div role="alert" className="notice">
      {children}
      {close ? (
        <button className="icon push" aria-label="Dismiss" onClick={close}>
          <IconX />
        </button>
      ) : null}
    </div>
  );
}
