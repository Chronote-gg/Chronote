import { IconCheck } from "@tabler/icons-react";
import { invoke } from "./desktopBridge";
import { fieldError, MeetingFields, tagsFrom } from "./MeetingFields";
import type { Recorder } from "./useRecorder";

export type SavedDetails = {
  title: string | null;
  tags: string[];
};

export type DetailsEdit = {
  details?: SavedDetails | null;
  draft?: { title: string; tags: string };
  saveState?: "saving" | "saved" | "failed";
};

function SaveMessage({
  state,
  dirty,
  invalid,
}: {
  state: DetailsEdit["saveState"];
  dirty: boolean;
  invalid: boolean;
}) {
  if (state === "failed")
    return (
      <small className="error" role="alert">
        Couldn’t save details. Try again.
      </small>
    );
  if (state === "saved")
    return (
      <small role="status" className="confirmed">
        <IconCheck aria-hidden="true" /> Saved on this computer.
      </small>
    );
  if (invalid || state === "saving") return null;
  return (
    <small role="status">
      {dirty ? "Save before stopping." : "Separate tags with commas."}
    </small>
  );
}

export function RecordingDetails({ recorder }: { recorder: Recorder }) {
  const { recording, changeDetails } = recorder;
  const { startedAt, details, draft, saveState } = recording;
  const saved = {
    title: details?.title ?? "",
    tags: details?.tags.join(", ") ?? "",
  };
  const fields = draft ?? saved;
  const dirty = fields.title !== saved.title || fields.tags !== saved.tags;
  const saving = saveState === "saving";
  const invalid = Boolean(fieldError(fields.title, fields.tags));
  const disabled = saving || !dirty || invalid;

  async function save() {
    if (!startedAt || disabled) return;
    changeDetails({ saveState: "saving" });
    try {
      const value = await invoke<SavedDetails>("save_recording_details", {
        startedAt,
        title: fields.title.trim() || null,
        tags: tagsFrom(fields.tags),
      });
      changeDetails({ details: value, draft: undefined, saveState: "saved" });
    } catch {
      changeDetails({ saveState: "failed" });
    }
  }

  return (
    <form
      className="capture-details scroll"
      aria-label="Recording details"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <MeetingFields
        {...fields}
        disabled={saving}
        onTitleChange={(title) =>
          changeDetails({ draft: { ...fields, title }, saveState: undefined })
        }
        onTagsChange={(tags) =>
          changeDetails({ draft: { ...fields, tags }, saveState: undefined })
        }
      />
      <div className="row">
        <button type="submit" className="primary" disabled={disabled}>
          {saving ? "Saving…" : "Save details"}
        </button>
        {dirty ? (
          <button
            type="button"
            className="quiet"
            disabled={saving}
            onClick={() =>
              changeDetails({ draft: undefined, saveState: undefined })
            }
          >
            Revert
          </button>
        ) : null}
        <SaveMessage state={saveState} dirty={dirty} invalid={invalid} />
      </div>
    </form>
  );
}
