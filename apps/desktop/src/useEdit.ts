import { useState } from "react";
import { sameTags } from "../../../src/utils/tags";
import { tagsFrom, tagError } from "./MeetingFields";
import type {
  DesktopMeetingDetails,
  PersonalMeetingChange,
  PersonalMeetingReceipt,
} from "../../../src/types/desktopMeetings";
import {
  buildImportedMeetingNotes,
  importedNotesPrefix,
  type ImportedNotesSource,
  isHttpSourceUrl,
  normalizeImportedNotesSource,
  NOTES_EDITOR_MARKDOWN_BYTE_LIMIT,
} from "../../../src/utils/importedNotes";
import type { LibraryAccount, MeetingKey } from "./library";
import { invoke } from "./desktopBridge";
import type { Session } from "./session";

export type ManagementProps = {
  account: LibraryAccount;
  item: MeetingKey;
  meeting: DesktopMeetingDetails;
  session: Session;
  path: string;
  saved: (receipt: PersonalMeetingReceipt) => void;
  refresh: () => void;
};
export type Editor = "rename" | "tags" | "replace" | "append" | "archive";
const stale =
  "This meeting changed. Copy anything you want to keep, then refresh to see the latest version.";

function problem(reason: unknown) {
  switch (reason) {
    case "meeting_changed":
      return { message: stale, refresh: true };
    case "meeting_unavailable":
      return {
        message:
          "This meeting is no longer editable. Copy your draft before closing.",
        refresh: true,
      };
    case "insufficient_scope":
    case "invalid_token":
      return {
        message: "Sign in again before saving. Copy your draft first.",
        refresh: true,
      };
    case "invalid_name":
      return {
        message:
          "Choose a name with up to 5 words, using letters A to Z, numbers and spaces.",
      };
    case "invalid_notes":
      return { message: "Your notes are empty or over the 30 KB limit." };
    case "rate_limited":
      return { message: "Too many requests. Try again in a moment." };
    case "recording_active":
      return { message: "Finish recording before saving your changes." };
    default:
      return {
        message:
          "Couldn’t confirm the change. Copy your draft and refresh to see whether it was saved.",
        refresh: true,
      };
  }
}
export function original(mode: Editor, meeting: DesktopMeetingDetails) {
  if (mode === "rename") return meeting.title;
  if (mode === "tags") return meeting.tags.join(", ");
  if (mode === "replace") return meeting.notes;
  return "";
}

export function proposedText(
  mode: Editor,
  meeting: DesktopMeetingDetails,
  text: string,
  source: ImportedNotesSource,
) {
  if (mode === "append" || mode === "replace")
    return buildImportedMeetingNotes({
      currentNotes: meeting.notes,
      importedNotes: text,
      source,
      mode,
    });
  return text;
}

function validate(mode: Editor, text: string, preview: string) {
  if (mode === "archive" || !text.trim()) return "";
  if (mode === "tags") return tagError(text);
  if (mode === "rename") {
    const name = text.trim().replace(/\s+/g, " ");
    return /^[A-Za-z0-9 ]+$/.test(name) &&
      name.split(" ").length <= 5 &&
      name.length <= 60
      ? ""
      : "Use up to 5 words and 60 characters. Choose letters A to Z, numbers and spaces.";
  }
  if (
    new TextEncoder().encode(preview).length > NOTES_EDITOR_MARKDOWN_BYTE_LIMIT
  )
    return "Shorten the combined notes to 30 KB or less.";
  return "";
}

function changeFor(
  mode: Editor,
  meeting: DesktopMeetingDetails,
  text: string,
  source: ImportedNotesSource,
): PersonalMeetingChange {
  switch (mode) {
    case "archive":
      return { kind: "archive", archived: !meeting.edit?.archived };
    case "rename":
      return { kind: "rename", name: text.trim() };
    case "tags":
      return { kind: "tags", tags: tagsFrom(text), expectedTags: meeting.tags };
    default:
      return { kind: "notes", mode, notes: text, ...source };
  }
}

function draftState(
  mode: Editor,
  meeting: DesktopMeetingDetails,
  text: string,
  origin: ImportedNotesSource,
  issue: string,
) {
  const initial = original(mode, meeting);
  const changed =
    mode === "tags"
      ? text !== initial && !sameTags(meeting.tags, tagsFrom(text))
      : text !== initial;
  const dirty = changed || Boolean(origin.sourceName || origin.sourceUrl);
  const ready =
    mode === "archive" ||
    (changed && (mode === "tags" || text.trim() !== "") && !issue);
  return { dirty, ready };
}

export function useEdit(props: ManagementProps, mode: Editor) {
  const { meeting, item, account, saved } = props;
  const [text, setText] = useState(() => original(mode, meeting));
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof problem>>();
  const [source, setSource] = useState<ImportedNotesSource>({});
  const origin = normalizeImportedNotesSource(source);
  const preview = proposedText(mode, meeting, text, origin);
  const issue =
    origin.sourceUrl && !isHttpSourceUrl(origin.sourceUrl)
      ? "Enter a source URL starting with http:// or https://."
      : validate(mode, text, preview);
  const { dirty, ready } = draftState(mode, meeting, text, origin, issue);
  function updateSource(patch: ImportedNotesSource) {
    if (!failure?.refresh) setFailure(undefined);
    setSource((current) => ({ ...current, ...patch }));
  }
  function change(next: string) {
    if (!failure?.refresh) setFailure(undefined);
    setText(next);
  }
  async function save() {
    if (working || !ready || failure?.refresh || !meeting.edit) return;
    setWorking(true);
    setFailure(undefined);
    try {
      const receipt = await invoke<PersonalMeetingReceipt>(
        "edit_personal_meeting",
        {
          apiBaseUrl: account.apiBaseUrl,
          userId: account.userId,
          request: {
            id: item.id,
            serverId: item.serverId,
            expected: meeting.edit,
            change: changeFor(mode, meeting, text, origin),
          },
        },
      );
      saved(receipt);
    } catch (reason) {
      setFailure(problem(reason));
    } finally {
      setWorking(false);
    }
  }
  return {
    text,
    dirty,
    change,
    source,
    updateSource,
    working,
    save,
    preview,
    additionStart:
      mode === "append" ? importedNotesPrefix(meeting.notes).length : undefined,
    ready: ready && !working,
    problem: failure?.message ?? issue,
    refresh: failure?.refresh,
  };
}
