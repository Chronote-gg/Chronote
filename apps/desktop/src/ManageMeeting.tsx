import { useLayoutEffect, useRef, useState } from "react";
import {
  IconArchive,
  IconArchiveOff,
  IconChevronRight,
  IconFilePlus,
  IconNotes,
  IconPencil,
  IconTextSize,
  IconTags,
  IconX,
} from "@tabler/icons-react";
import { ApprovalButton, CopyButton, Dialog, PortalLink } from "./StudioParts";
import { tagsFrom } from "./MeetingFields";
import { NotesBody } from "./NotesBody";
import { NotesFilePicker, NoteSource } from "./NoteImport";
import { useEdit, type Editor, type ManagementProps } from "./useEdit";
import "./manage.css";

function menu(archived: boolean) {
  return [
    {
      mode: "rename",
      label: "Rename meeting",
      icon: IconTextSize,
      save: "Rename",
    },
    {
      mode: "tags",
      label: "Edit tags",
      icon: IconTags,
      save: "Save tags",
    },
    {
      mode: "replace",
      label: "Edit notes",
      icon: IconNotes,
      save: "Save notes",
    },
    {
      mode: "append",
      label: "Append notes",
      icon: IconFilePlus,
      save: "Append notes",
    },
    archived
      ? {
          mode: "archive",
          label: "Restore meeting",
          icon: IconArchiveOff,
          save: "Restore",
        }
      : {
          mode: "archive",
          label: "Archive meeting",
          icon: IconArchive,
          save: "Archive",
        },
  ] satisfies {
    mode: Editor;
    label: string;
    icon: typeof IconNotes;
    save: string;
  }[];
}

function Choices(props: ManagementProps & { choose: (mode: Editor) => void }) {
  const { meeting, session, choose, path } = props;
  const approved = session.user?.scopes.includes("personal_meetings:write");
  return (
    <div className="manage">
      <p className="manage-name">{meeting.title}</p>
      {approved ? (
        <div className="manage-menu">
          {menu(Boolean(meeting.edit?.archived)).map(
            ({ mode, label, icon: Icon }) => (
              <button key={mode} className="quiet" onClick={() => choose(mode)}>
                <Icon />
                {label}
                <IconChevronRight className="push" />
              </button>
            ),
          )}
        </div>
      ) : (
        <>
          <p>
            Allow Desktop to rename and archive personal meetings you own, and
            edit their tags and notes. Approve in your browser using this
            account.
          </p>
          <p>
            Anyone with access can see your edits. Notes can sync to a connected
            Notion page.
          </p>
          {session.warning ? (
            <p role="alert" className="error">
              {session.warning}
            </p>
          ) : null}
        </>
      )}
      <div className="row wrap">
        {session.waiting !== "edit" ? (
          <PortalLink session={session} path={path}>
            Open in Chronote
          </PortalLink>
        ) : null}
        {approved ? null : <ApprovalButton session={session} kind="edit" />}
      </div>
    </div>
  );
}

type Draft = ReturnType<typeof useEdit>;
function DraftPreview({ draft }: { draft: Draft }) {
  const preview = useRef<HTMLElement>(null);
  const { additionStart } = draft;
  useLayoutEffect(() => {
    const container = preview.current;
    if (!container || additionStart === undefined) return;
    const heading = container.querySelector<HTMLElement>(
      `h2[data-note-start="${additionStart}"]`,
    );
    if (heading) container.scrollTop = heading.offsetTop - 12;
  }, [additionStart]);
  return (
    <section
      ref={preview}
      className="draft-preview scroll"
      aria-label="Preview notes"
      tabIndex={0}
    >
      <NotesBody
        text={draft.preview}
        markSections={additionStart !== undefined}
      />
    </section>
  );
}

function TagEditor({ draft }: { draft: Draft }) {
  const input = useRef<HTMLInputElement>(null);
  const tags = tagsFrom(draft.text);
  function remove(tag: string) {
    draft.change(tags.filter((value) => value !== tag).join(", "));
    input.current?.focus();
  }
  return (
    <>
      <label>
        Tags
        <input
          ref={input}
          aria-describedby="tag-guidance"
          value={draft.text}
          disabled={draft.working}
          onChange={(event) => draft.change(event.currentTarget.value)}
          placeholder="Planning, design"
        />
      </label>
      <p id="tag-guidance">
        {tags.length === 0 && draft.dirty
          ? "Saving will remove all tags from this meeting."
          : tags.length
            ? "Separate tags with commas. Select a tag below to remove it."
            : "Separate tags with commas."}
      </p>
      {tags.length <= 20 && tags.length > 0 ? (
        <div className="row wrap tag-draft scroll">
          {tags.map((tag) => (
            <button
              className="quiet"
              key={tag}
              aria-label={`Remove ${tag}`}
              disabled={draft.working}
              onClick={() => remove(tag)}
            >
              <span>{tag}</span>
              <IconX />
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}

function EditField({
  mode,
  draft,
  archived,
}: {
  mode: Editor;
  draft: Draft;
  archived: boolean;
}) {
  const [preview, setPreview] = useState(false);
  if (mode === "archive")
    return (
      <p>
        {archived
          ? "This meeting will return to your active list."
          : "Find this meeting later under Archived. The recording, notes and access stay the same."}
      </p>
    );
  if (mode === "tags") return <TagEditor draft={draft} />;
  if (mode === "rename")
    return (
      <>
        <label>
          Meeting name
          <input
            value={draft.text}
            disabled={draft.working}
            onChange={(event) => draft.change(event.currentTarget.value)}
          />
        </label>
        <p>Use up to 5 words. Chronote adds a number if this name is taken.</p>
      </>
    );
  const label = mode === "append" ? "Additional notes" : "Meeting notes";
  return (
    <>
      <div className="row edit-tools">
        <label htmlFor="notes-draft">{label}</label>
        {preview ? null : <NotesFilePicker draft={draft} />}
        <button
          className="quiet"
          aria-pressed={preview}
          onClick={() => setPreview(!preview)}
        >
          {preview ? "Write" : "Preview"}
        </button>
      </div>
      {preview ? (
        <DraftPreview draft={draft} />
      ) : (
        <textarea
          id="notes-draft"
          className="notes-draft scroll"
          disabled={draft.working}
          value={draft.text}
          placeholder="Paste or write Markdown…"
          onChange={(e) => draft.change(e.currentTarget.value)}
        />
      )}
      <NoteSource draft={draft} append={mode === "append"} />
      <p>Changes are visible to anyone with access and may sync to Notion.</p>
    </>
  );
}

function Discard({ keep, discard }: { keep: () => void; discard: () => void }) {
  return (
    <div className="manage">
      <p>You have unsaved changes. Closing this editor will discard them.</p>
      <div className="row wrap">
        <button className="quiet" onClick={keep}>
          Keep editing
        </button>
        <button className="secondary-button push" onClick={discard}>
          Discard changes
        </button>
      </div>
    </div>
  );
}

function EditorActions({
  draft,
  leave,
  label,
}: {
  draft: Draft;
  leave: (next: "close" | "refresh") => void;
  label: string;
}) {
  return (
    <div className="row wrap">
      <button
        className="quiet"
        disabled={draft.working}
        onClick={() => leave("close")}
      >
        Cancel
      </button>
      {draft.problem && draft.dirty && draft.text ? (
        <CopyButton label="Copy draft" value={draft.text} />
      ) : null}
      {draft.refresh ? (
        <button
          className="secondary-button push"
          onClick={() => leave("refresh")}
        >
          Refresh meeting
        </button>
      ) : (
        <button
          className="primary push"
          disabled={!draft.ready}
          onClick={() => void draft.save()}
        >
          {draft.working ? "Saving…" : label}
        </button>
      )}
    </div>
  );
}

function EditorWindow(
  props: ManagementProps & { mode: Editor; close: () => void },
) {
  const { mode, meeting, close, refresh } = props;
  const archived = Boolean(meeting.edit?.archived);
  const [discard, setDiscard] = useState<"close" | "refresh">();
  const draft = useEdit(
    {
      ...props,
      saved: (receipt) => {
        props.saved(receipt);
        close();
      },
    },
    mode,
  );
  const action = menu(archived).find((choice) => choice.mode === mode);
  function leave(next: "close" | "refresh") {
    if (draft.working) return;
    if (draft.dirty) {
      setDiscard(next);
      return;
    }
    close();
    if (next === "refresh") refresh();
  }
  const keep = () => setDiscard(undefined);
  function abandon() {
    close();
    if (discard === "refresh") refresh();
  }
  return (
    <Dialog
      title={discard ? "Discard changes?" : (action?.label ?? "Edit meeting")}
      close={discard ? keep : () => leave("close")}
    >
      {discard ? (
        <Discard keep={keep} discard={abandon} />
      ) : (
        <div className="manage editing">
          <p className="manage-name">{meeting.title}</p>
          <EditField mode={mode} draft={draft} archived={archived} />
          {draft.problem ? (
            <p role="alert" className="error">
              {draft.problem}
            </p>
          ) : null}
          <EditorActions
            draft={draft}
            leave={leave}
            label={action?.save ?? "Save"}
          />
        </div>
      )}
    </Dialog>
  );
}

export function ManageMeeting(props: ManagementProps) {
  const [step, setStep] = useState<"menu" | Editor>();
  if (!props.meeting.edit) return null;
  const close = () => {
    void props.session.cancelApproval("edit");
    setStep(undefined);
  };
  return (
    <>
      <button
        className="icon manage-button"
        aria-label="Manage meeting"
        title="Manage meeting"
        onClick={() => setStep("menu")}
      >
        <IconPencil />
        <span>Manage</span>
      </button>
      {step === "menu" ? (
        <Dialog title="Manage meeting" close={close}>
          <Choices {...props} choose={setStep} />
        </Dialog>
      ) : step ? (
        <EditorWindow {...props} mode={step} close={close} />
      ) : null}
    </>
  );
}
