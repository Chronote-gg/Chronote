import { useEffect, useRef, useState } from "react";
import { IconFileImport } from "@tabler/icons-react";
import {
  IMPORT_NOTES_SOURCE_NAME_LIMIT,
  IMPORT_NOTES_SOURCE_URL_LIMIT,
  normalizeImportedNotes,
  NOTES_EDITOR_MARKDOWN_BYTE_LIMIT,
} from "../../../src/utils/importedNotes";
import type { useEdit } from "./useEdit";
import { NotesBody } from "./NotesBody";
import { Dialog } from "./StudioParts";

type Draft = ReturnType<typeof useEdit>;
type FileResult = { text: string } | { error: string };

async function readNotes(file: File): Promise<FileResult> {
  if (!/\.(md|markdown|txt)$/i.test(file.name))
    return {
      error: "Choose a Markdown or text file (.md, .markdown or .txt).",
    };
  if (file.size > NOTES_EDITOR_MARKDOWN_BYTE_LIMIT)
    return { error: "Choose a file no larger than 30 KB." };
  try {
    const bytes = await file.arrayBuffer();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\0")) return { error: "Choose a UTF-8 text file." };
    const notes = normalizeImportedNotes(text);
    return notes ? { text: notes } : { error: "This file is empty." };
  } catch {
    return {
      error: "Couldn’t read this file. Check that it’s saved as UTF-8 text.",
    };
  }
}

function ReviewFile({
  file,
  draft,
  close,
}: {
  file: File;
  draft: Draft;
  close: () => void;
}) {
  const [result, setResult] = useState<FileResult>();
  useEffect(() => {
    void readNotes(file).then(setResult);
  }, [file]);
  const text = result && "text" in result ? result.text : "";
  const existing = draft.text.trimEnd();
  function useText(next: string) {
    draft.change(next);
    close();
  }
  return (
    <Dialog title="Review notes file" close={close}>
      <div className="manage file-review">
        <p className="manage-name" title={file.name}>
          {file.name}
        </p>
        {!result ? <p role="status">Reading file…</p> : null}
        {result && "error" in result ? (
          <p role="alert" className="error">
            {result.error}
          </p>
        ) : null}
        {text ? (
          <>
            <section
              className="file-preview scroll"
              tabIndex={0}
              aria-label="File preview"
            >
              <NotesBody text={text} />
            </section>
            <p>
              Only the text goes into your draft. Review it before saving the
              meeting.
            </p>
          </>
        ) : null}
        <div className="row wrap file-actions">
          <button className="quiet" onClick={close}>
            Cancel
          </button>
          {text && existing ? (
            <button
              className="secondary-button push"
              onClick={() => useText(text)}
            >
              Replace draft
            </button>
          ) : null}
          {text ? (
            <button
              className={existing ? "primary" : "primary push"}
              onClick={() =>
                useText(existing ? existing + "\n\n" + text : text)
              }
            >
              {existing ? "Add below draft" : "Use text"}
            </button>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}

export function NotesFilePicker({ draft }: { draft: Draft }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        aria-label="Notes file"
        accept=".md,.markdown,.txt"
        onChange={(event) => {
          setFile(event.currentTarget.files?.[0]);
          event.currentTarget.value = "";
        }}
      />
      <button
        className="quiet"
        disabled={draft.working}
        onClick={() => input.current?.click()}
        title="Open a Markdown or text file up to 30 KB"
      >
        <IconFileImport /> Open file
      </button>
      {file ? (
        <ReviewFile
          file={file}
          draft={draft}
          close={() => setFile(undefined)}
        />
      ) : null}
    </>
  );
}

export function NoteSource({
  draft,
  append,
}: {
  draft: Draft;
  append: boolean;
}) {
  return (
    <details
      className="note-source"
      onToggle={(event) => {
        if (event.currentTarget.open)
          event.currentTarget.scrollIntoView({ block: "start" });
      }}
    >
      <summary>Source (optional)</summary>
      <div className="source-inputs">
        <label>
          Source name
          <input
            value={draft.source.sourceName ?? ""}
            disabled={draft.working}
            maxLength={IMPORT_NOTES_SOURCE_NAME_LIMIT}
            onChange={(event) =>
              draft.updateSource({ sourceName: event.currentTarget.value })
            }
          />
        </label>
        <label>
          Source URL
          <input
            type="url"
            value={draft.source.sourceUrl ?? ""}
            disabled={draft.working}
            maxLength={IMPORT_NOTES_SOURCE_URL_LIMIT}
            placeholder="https://"
            onChange={(event) =>
              draft.updateSource({ sourceUrl: event.currentTarget.value })
            }
          />
        </label>
      </div>
      <p>
        {append
          ? "The source appears above the added text and in the version history."
          : "The source is saved in the version history."}
      </p>
    </details>
  );
}
