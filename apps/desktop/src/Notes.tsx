import { useLayoutEffect, useRef, type ReactNode } from "react";
import { IconFileText, IconSearch } from "@tabler/icons-react";
import type { DesktopMeetingDetails } from "../../../src/types/desktopMeetings";
import { useTextHighlights } from "./textHighlights";
import { FindBar, useFindField } from "./FindBar";
import { NotesBody } from "./NotesBody";
import { CopyButton, PortalLink } from "./StudioParts";
import { notesText } from "./meetingText";
import { isLive, type MeetingKey } from "./library";
import type { Session } from "./session";

function useCurrentMatch(match: Range | undefined) {
  const pane = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const reader = pane.current;
    if (!match || !reader) return;
    const current = new Highlight(match);
    current.priority = 1;
    CSS.highlights.set("notes-current", current);
    const showMatch = () => {
      const line = match.getBoundingClientRect();
      const area = reader.getBoundingClientRect();
      if (line.top >= area.top && line.bottom <= area.bottom) return;
      reader.scrollTop += line.top - area.top - (area.height - line.height) / 2;
    };
    showMatch();
    const resize = new ResizeObserver(showMatch);
    resize.observe(reader);
    return () => {
      resize.disconnect();
      CSS.highlights.delete("notes-current");
    };
  }, [match]);
  return pane;
}

function NoteReader({
  meeting,
  initialQuery,
  children,
}: {
  meeting: DesktopMeetingDetails;
  initialQuery?: string;
  children: ReactNode;
}) {
  const field = useFindField("notes", initialQuery);
  const { content, matches } = useTextHighlights(
    "notes-match",
    field.query,
    meeting,
  );
  const { bar, match } = field.results(matches);
  const pane = useCurrentMatch(match);
  return (
    <section
      className="notes-pane"
      aria-label="Saved meeting notes"
      tabIndex={-1}
    >
      {field.open ? <FindBar {...bar} /> : null}
      <div ref={pane} className="reading scroll">
        {!field.open ? (
          <button
            className="icon find-notes"
            aria-label="Search notes"
            title="Find in notes (Ctrl+F)"
            onClick={field.show}
          >
            <IconSearch />
          </button>
        ) : null}
        <div ref={content}>
          {meeting.summary ? (
            <p className="summary">{meeting.summary}</p>
          ) : null}
          <NotesBody text={meeting.notes} />
        </div>
        {children}
      </div>
    </section>
  );
}

function waitingTitle(status: string) {
  if (isLive(status)) return "Notes after recording";
  if (status === "processing") return "Preparing your notes";
  if (status === "failed") return "Processing failed";
  if (status === "cancelled") return "Meeting cancelled";
  return "No notes available";
}

function waitingCopy(status: string) {
  if (isLive(status))
    return "Notes will appear here after the recording ends and processing finishes.";
  if (status === "processing")
    return "This page updates automatically when the notes are ready.";
  return "Open this meeting in Chronote to review its status and available actions.";
}

export function Notes({
  item,
  initialQuery,
  meeting,
  session,
  path,
}: {
  item: MeetingKey;
  initialQuery?: string;
  meeting: DesktopMeetingDetails;
  session: Session;
  path: string;
}) {
  if (!meeting.notes.trim())
    return (
      <div className="blank">
        <IconFileText />
        <h2>{waitingTitle(meeting.status)}</h2>
        <p>{waitingCopy(meeting.status)}</p>
        <PortalLink session={session} path={path}>
          Open in Chronote
        </PortalLink>
      </div>
    );
  return (
    <NoteReader meeting={meeting} initialQuery={initialQuery}>
      <div className="row wrap actions">
        <CopyButton label="Copy notes" value={notesText(meeting)} />
        <CopyButton
          label="Copy meeting link"
          copiedLabel="Link copied. Access unchanged."
          value={session.endpoints.portal + path}
        />
        {meeting.actionsAvailable ? null : meeting.askLinkAvailable &&
          !meeting.personal ? (
          <PortalLink
            session={session}
            path={
              "/portal/server/" +
              encodeURIComponent(item.serverId) +
              "/ask?" +
              new URLSearchParams({ contextMeetingId: item.id })
            }
          >
            Ask about this meeting
          </PortalLink>
        ) : (
          <PortalLink session={session} path={path}>
            {meeting.personalShares
              ? "Edit or share in Chronote"
              : "Open in browser"}
          </PortalLink>
        )}
      </div>
    </NoteReader>
  );
}
