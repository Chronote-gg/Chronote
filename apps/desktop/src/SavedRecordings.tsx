import { IconFolder, IconRefresh } from "@tabler/icons-react";
import { RetainedRecordingCard } from "./RetainedRecordingCard";
import type { Session } from "./session";
import type { Recorder } from "./useRecorder";

type SavedProps = {
  recorder: Recorder;
  session: Session;
  full?: boolean;
};

function SavedStatus({ recorder }: Pick<SavedProps, "recorder">) {
  const { saved } = recorder;
  if (recorder.initializing || saved.scanning)
    return (
      <p role="status">
        {recorder.statusUnavailable
          ? "Check the recorder before refreshing saved files."
          : "Checking this computer…"}
      </p>
    );
  if (saved.error) return null;
  if (saved.otherAccount)
    return (
      <p className="saved-account">
        Some recordings on this computer belong to another account. Sign in to
        that account to see them.
      </p>
    );
  if (saved.items.length) return null;
  return (
    <div className="blank">
      <IconFolder />
      <h2>No saved recordings</h2>
      <p>
        Interrupted uploads and paused drafts will appear here. Uploaded
        meetings live in My meetings.
      </p>
    </div>
  );
}

function SavedCards({ recorder, session }: SavedProps) {
  const { saved } = recorder;
  if (!session.user) return null;
  const destination = {
    name: session.user.username,
    service: new URL(session.endpoints.api).host,
  };
  return saved.items.map((item) => (
    <RetainedRecordingCard
      key={item.recordingId}
      retained={item}
      destination={destination}
      runningAction={
        saved.action?.recordingId === item.recordingId
          ? saved.action.action
          : null
      }
      busy={recorder.busy || saved.scanning || Boolean(saved.action)}
      isRecording={recorder.active}
      onRetry={recorder.retry}
      onDelete={(id) => void saved.perform(id, "delete")}
      onOpen={(id) => void saved.perform(id, "open")}
    />
  ));
}

export function SavedRecordings({
  recorder,
  session,
  full = false,
}: SavedProps) {
  const { saved } = recorder;
  if (!full && !saved.items.length && !saved.error) return null;
  return (
    <section className={"saved " + (full ? "full-page scroll" : "")}>
      <div className="row">
        {full ? <h1>Saved recordings</h1> : <h2>Saved recordings</h2>}
        <button
          className="icon push"
          aria-label="Refresh saved files"
          disabled={
            recorder.busy ||
            recorder.active ||
            saved.scanning ||
            Boolean(saved.action)
          }
          onClick={saved.refresh}
        >
          <IconRefresh />
        </button>
      </div>
      {saved.error ? (
        <p className="error" role="alert">
          {saved.error}
        </p>
      ) : null}
      {full ? <SavedStatus recorder={recorder} /> : null}
      <SavedCards recorder={recorder} session={session} />
    </section>
  );
}
