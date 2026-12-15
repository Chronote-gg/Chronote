import { useState } from "react";
import { IconDownload } from "@tabler/icons-react";
import type { DesktopMeetingDetails } from "../../../src/types/desktopMeetings";
import {
  libraryError,
  readMeetings,
  type LibraryAccount,
  type MeetingKey,
} from "./library";
import { meetingText, type CopyFormat } from "./meetingText";
import { SaveCopyDialog } from "./SaveCopyDialog";

type Props = {
  account: LibraryAccount;
  item: MeetingKey;
  meeting: DesktopMeetingDetails;
};
const formats: { value: CopyFormat; label: string; hint: string }[] = [
  { value: "markdown", label: "Notes", hint: "Markdown · .md" },
  { value: "text", label: "Transcript", hint: "Plain text · .txt" },
  { value: "json", label: "Meeting data", hint: "JSON · .json" },
];
const ready = (meeting: DesktopMeetingDetails) =>
  meeting.status === "complete" || meeting.status === "interrupted";

function unavailable(reason: unknown): never {
  throw new Error(libraryError(reason));
}

async function prepare(
  { account, item }: Props,
  format: CopyFormat,
  includeTranscript: boolean,
) {
  const key = { id: item.id, serverId: item.serverId };
  const detail = await readMeetings(account, "detail", key).catch(unavailable);
  if (!ready(detail))
    throw new Error("Wait for this meeting to finish before exporting.");
  if (format === "markdown" && !detail.notes.trim())
    throw new Error("This meeting has no notes to save.");
  if (includeTranscript && !detail.transcriptEnabled)
    throw new Error(
      "Transcript access is off. Choose a copy without the transcript.",
    );
  const timeline = includeTranscript
    ? await readMeetings(account, "transcript", key).catch(unavailable)
    : undefined;
  if (timeline && !timeline.events.length && !timeline.fallbackText?.trim())
    throw new Error("There’s no transcript to save for this meeting.");
  return {
    format,
    title: detail.title,
    contents: meetingText(format, detail, timeline),
  };
}

function ExportDialog(props: Props & { close: () => void }) {
  const { meeting, account, close } = props;
  const [format, setFormat] = useState<CopyFormat>(
    meeting.notes.trim() ? "markdown" : "json",
  );
  const [checked, setChecked] = useState(false);

  const choices = formats.map((option) => ({
    ...option,
    disabled:
      option.value === "markdown"
        ? !meeting.notes.trim()
        : option.value === "text" && !meeting.transcriptEnabled,
  }));
  return (
    <SaveCopyDialog
      account={account}
      title="Export meeting"
      name={meeting.title}
      close={close}
      choices={choices}
      value={format}
      choose={(next) => {
        setFormat(next);
        setChecked(false);
      }}
      prepare={() =>
        prepare(
          props,
          format,
          format === "text" || (format === "json" && checked),
        )
      }
      detail={copyHint(meeting, format, checked)}
    >
      {(busy) =>
        format === "json" && meeting.transcriptEnabled ? (
          <label className="row">
            <input
              type="checkbox"
              disabled={busy}
              checked={checked}
              onChange={(event) => setChecked(event.currentTarget.checked)}
            />
            Include transcript
          </label>
        ) : null
      }
    </SaveCopyDialog>
  );
}

function copyHint(
  meeting: DesktopMeetingDetails,
  format: CopyFormat,
  checked: boolean,
) {
  if (format === "text" || checked)
    return meeting.personal
      ? "Includes the full transcript with timestamps, even when you’ve filtered the view."
      : "Includes the full transcript, chat and meeting events, even when you’ve filtered the view.";
  if (format === "json")
    return "Includes meeting details, attendees and notes. Audio stays in Chronote.";
  return "Save the summary and notes in a file you can edit.";
}

export function ExportButton(props: Props) {
  const [open, setOpen] = useState(false);
  if (!ready(props.meeting)) return null;
  return (
    <>
      <button
        className="icon export-button"
        aria-label="Export meeting"
        title="Export meeting"
        onClick={() => setOpen(true)}
      >
        <IconDownload />
        <span>Export</span>
      </button>
      {open ? <ExportDialog {...props} close={() => setOpen(false)} /> : null}
    </>
  );
}
