import { useEffect, useRef, useState, type ReactNode } from "react";
import { IconDownload, IconCheck } from "@tabler/icons-react";
import { formatError, invoke } from "./desktopBridge";
import type { LibraryAccount } from "./library";
import type { CopyFormat } from "./meetingText";
import { Dialog } from "./StudioParts";

export type ChatFormat = "ask-text" | "ask-json";
type Format = CopyFormat | ChatFormat;
type ExportProps<T extends Format> = {
  account: LibraryAccount;
  title: string;
  name: string;
  close: () => void;
  choices: { value: T; label: string; hint: string; disabled?: boolean }[];
  value: T;
  choose: (value: T) => void;
  prepare: () => Promise<{ format: T; title: string; contents: string }>;
  detail: string;
  children?: (busy: boolean) => ReactNode;
};

export function SaveCopyDialog<T extends Format>({
  account,
  title,
  name,
  close,
  choices,
  value: format,
  choose,
  prepare,
  detail,
  children,
}: ExportProps<T>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function save() {
    if (busy) return;
    setBusy(true);
    setError("");

    try {
      const copy = await prepare();
      if (!active.current) return;
      const result = await invoke<boolean>("save_meeting_copy", {
        apiBaseUrl: account.apiBaseUrl,
        userId: account.userId,
        ...copy,
      });
      if (active.current) setSaved(result);
    } catch (reason) {
      if (active.current)
        setError(formatError(reason, "Couldn’t save this copy. Try again."));
    } finally {
      if (active.current) setBusy(false);
    }
  }
  return (
    <Dialog title={title} close={close}>
      {saved ? (
        <>
          <p role="status" className="row copy-saved">
            <IconCheck />
            Copy saved.
          </p>
          <div className="row">
            <button className="primary push" onClick={close}>
              Done
            </button>
          </div>
        </>
      ) : (
        <div className="export-options" onChange={() => setError("")}>
          <p className="copy-title" title={name}>
            {name}
          </p>
          <fieldset disabled={busy} aria-label="File format">
            {choices.map(({ value, label, hint, disabled }) => (
              <label className="row" key={value}>
                <input
                  type="radio"
                  name="format"
                  aria-label={label}
                  checked={format === value}
                  disabled={disabled}
                  onChange={() => choose(value)}
                />
                {label}
                <span className="push">{disabled ? "Unavailable" : hint}</span>
              </label>
            ))}
          </fieldset>
          {children?.(busy)}
          <p>{detail}</p>
          {error ? (
            <p role="alert" className="error">
              {error}
            </p>
          ) : null}
          <div className="row wrap">
            <button className="quiet" onClick={close}>
              Cancel
            </button>
            <button
              className="primary push"
              disabled={busy}
              onClick={() => void save()}
            >
              <IconDownload />
              {busy ? "Preparing…" : "Save a copy"}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
