import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Notes } from "./Notes";
import type { CorrectionReceipt } from "../../../src/types/desktopActions";
import { ManageMeeting } from "./ManageMeeting";
import { IconChevronRight, IconLock, IconRefresh } from "@tabler/icons-react";
import type {
  DesktopMeetingDetails,
  PersonalMeetingReceipt,
  DesktopTimeline,
} from "../../../src/types/desktopMeetings";
import {
  isLive,
  displayDate,
  duration,
  libraryError,
  readMeetings,
  type LibraryAccount,
  type MeetingKey,
} from "./library";
import { ExportButton } from "./MeetingExport";
import { transcriptTurns } from "./meetingText";
import { meetingPath } from "./useUpload";
import type { Session } from "./session";
import { Playback, ListenButton } from "./Playback";
import { DiscordLive } from "./LiveTranscript";
import { useDetail } from "./useDetail";
import { initials, Transcript } from "./Transcript";
import {
  MeetingPanel,
  MeetingTools,
  SavedNotice,
  supportsSharing,
  type ActionProps,
  type Panel,
} from "./MeetingActions";
import {
  BackButton,
  CopyButton,
  PortalLink,
  Tabs,
  Notice,
} from "./StudioParts";

type DetailsProps = { account: LibraryAccount; item: MeetingKey };
type ViewProps = DetailsProps &
  ActionProps & {
    session: Session;
    back: () => void;
    recording: boolean;
    eventId?: string;
    noteQuery?: string;
    source?: string;
  };
type Tab = "Notes" | "Transcript" | "People" | "Side by side";

type ShowSpeaker = (speaker: string) => void;
function Speakers({
  timeline,
  show,
}: {
  timeline: DesktopTimeline;
  show: ShowSpeaker;
}) {
  const counts = new Map<string, number>();
  for (const turn of timeline.events) {
    if (turn.type !== "voice" || !turn.speaker || !turn.text.trim()) continue;
    counts.set(turn.speaker, (counts.get(turn.speaker) ?? 0) + 1);
  }
  if (!counts.size) return null;
  return (
    <section className="speaker-list">
      <h2>Voices in the transcript</h2>
      <p>
        Choose a speaker to see their lines. Numbered voices are automatic
        labels and can be wrong.
      </p>
      {[...counts].map(([name, count]) => (
        <button
          className="person"
          key={name}
          aria-description="Show this speaker’s lines"
          onClick={() => show(name)}
        >
          <span className="speaker-initials" aria-hidden>
            {initials(name)}
          </span>
          <strong>{name}</strong>
          <small className="push">
            {count} {count === 1 ? "voice line" : "voice lines"}
          </small>
          <IconChevronRight />
        </button>
      ))}
    </section>
  );
}

function SavedTranscript({
  account,
  item,
  show,
  speaker,
  eventId,
  meetingUrl,
}: DetailsProps & {
  show?: ShowSpeaker;
  speaker?: string;
  eventId?: string;
  meetingUrl?: string;
}) {
  const [page, setPage] = useState<DesktopTimeline>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const { serverId, id } = item;
  useEffect(() => {
    let active = true;
    setError("");
    void readMeetings(account, "transcript", { serverId, id })
      .then((result) => {
        if (active) setPage(result);
      })
      .catch((reason) => {
        if (active) setError(libraryError(reason));
      });
    return () => {
      active = false;
    };
  }, [account, id, serverId, revision]);
  if (error)
    return (
      <div className="blank">
        <p>{error}</p>
        <button
          className="secondary-button"
          onClick={() => setRevision((n) => n + 1)}
        >
          Try again
        </button>
      </div>
    );
  if (!page)
    return (
      <div className="blank" role="status">
        Opening transcript…
      </div>
    );
  if (show) return <Speakers timeline={page} show={show} />;
  const turns = transcriptTurns(page);
  return (
    <Transcript
      initialSpeaker={speaker}
      initialEvent={eventId}
      meetingUrl={meetingUrl}
      turns={turns}
      chapters={page.chapters}
      recordingStart={page.audioStartOffsetSeconds}
      empty={
        <div className="blank">
          No transcript is available for this meeting.
        </div>
      }
    />
  );
}

function Timeline({
  account,
  item,
  meeting,
  speaker,
  eventId,
  meetingUrl,
  recheck,
}: DetailsProps & {
  recheck: () => void;
  meeting: DesktopMeetingDetails;
  speaker?: string;
  eventId?: string;
  meetingUrl: string;
}) {
  if (!meeting.transcriptEnabled)
    return (
      <div className="blank">
        <IconLock />
        <h2>Transcript access is off</h2>
        <p>The server controls who can read transcripts.</p>
      </div>
    );
  if (isLive(meeting.status) && meeting.meetingId && !meeting.personal) {
    return (
      <DiscordLive
        account={account}
        serverId={item.serverId}
        meetingId={meeting.meetingId}
        recheck={recheck}
      />
    );
  }
  return (
    <SavedTranscript
      key={meeting.status}
      eventId={eventId}
      meetingUrl={meetingUrl}
      account={account}
      item={item}
      speaker={speaker}
    />
  );
}

function useWideReader() {
  const container = useRef<HTMLElement>(null);
  const [wide, setWide] = useState(false);
  const [narrowTab, setNarrowTab] = useState<"Transcript" | "Notes">("Notes");
  function rememberPane({ target }: { target: EventTarget }) {
    if (!(target instanceof Element)) return;
    if (target.closest(".transcript")) setNarrowTab("Transcript");
    if (target.closest(".notes-pane")) setNarrowTab("Notes");
  }
  useLayoutEffect(() => {
    const node = container.current;
    if (!node) return;
    const update = () => setWide(node.clientWidth >= 780);
    const observer = new ResizeObserver(update);
    update();
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return { container, wide, narrowTab, rememberPane };
}

function sharingSummary({ personalShares, personal }: DesktopMeetingDetails) {
  if (!personal) return "Discord and meeting permissions still apply.";
  if (!personalShares)
    return "Anyone opening this link needs access to the meeting.";
  const { people, servers } = personalShares;
  if (!people && !servers)
    return "No people or servers are on the sharing list.";
  const audiences: string[] = [];
  if (people) audiences.push(people === 1 ? "1 person" : people + " people");
  if (servers)
    audiences.push(servers === 1 ? "1 server" : servers + " servers");
  return "Shared with " + audiences.join(" and ") + ".";
}

type PeopleProps = DetailsProps & {
  share?: () => void;
  meeting: DesktopMeetingDetails;
  show: ShowSpeaker;
  session: Session;
  path: string;
};

function LinkAccess({
  meeting,
  session,
  path,
  share,
}: Pick<PeopleProps, "meeting" | "session" | "path" | "share">) {
  return (
    <section className="link-access" aria-label="Link access">
      <h2>
        <IconLock aria-hidden /> Link access
      </h2>
      <p>{sharingSummary(meeting)}</p>
      <p>Copying this link doesn’t change who can open it.</p>
      <div className="row wrap">
        <CopyButton
          label="Copy meeting link"
          copiedLabel="Link copied. Access unchanged."
          value={session.endpoints.portal + path}
        />
        {share ? (
          <button className="quiet" onClick={share}>
            Manage sharing
          </button>
        ) : meeting.personalShares ? (
          <PortalLink session={session} path={path}>
            Manage sharing in Chronote
          </PortalLink>
        ) : null}
      </div>
    </section>
  );
}

function People({
  meeting,
  account,
  item,
  show,
  session,
  path,
  share,
}: PeopleProps) {
  return (
    <div className="reading scroll">
      <div className="people-layout">
        <section className="attendees">
          <h2>Attendees</h2>
          {meeting.attendees.length ? (
            meeting.attendees.map((name, index) => (
              <div className="person" key={index}>
                <span className="speaker-initials" aria-hidden>
                  {initials(name)}
                </span>
                <span>{name}</span>
              </div>
            ))
          ) : (
            <p>There are no named attendees.</p>
          )}
        </section>
        <LinkAccess
          share={share}
          meeting={meeting}
          session={session}
          path={path}
        />
      </div>
      {meeting.transcriptEnabled && !isLive(meeting.status) ? (
        <SavedTranscript
          key={meeting.status}
          account={account}
          item={item}
          show={show}
        />
      ) : null}
    </div>
  );
}

function MeetingMeta({
  meeting,
  source,
  openPanel,
  openAsk,
}: ActionProps & {
  openPanel: (panel: Panel) => void;
  meeting: DesktopMeetingDetails;
  source?: string;
}) {
  const origin = meeting.personal ? "Personal" : (source ?? "Discord");
  return (
    <>
      {supportsSharing(meeting) ? (
        <div className="meeting-headline">
          <h1 title={meeting.title} aria-description={origin}>
            {meeting.title}
          </h1>
          <MeetingTools meeting={meeting} openAsk={openAsk} open={openPanel} />
        </div>
      ) : (
        <h1 title={meeting.title} aria-description={origin}>
          {meeting.title}
        </h1>
      )}
      <div className="metadata">
        <span className="meeting-source" title={origin}>
          {origin}
        </span>
        <span>{displayDate(meeting.timestamp)}</span>
        {meeting.edit?.archived ? (
          <small className="tag">Archived</small>
        ) : null}
        {meeting.duration > 0 ? (
          <span>{duration(meeting.duration)}</span>
        ) : null}
        {isLive(meeting.status) ? (
          <strong className="on-air">Live</strong>
        ) : null}
        {meeting.status === "processing" ? (
          <strong role="status">Processing</strong>
        ) : null}
        {meeting.tags.map((tag) => (
          <small className="tag" key={tag}>
            {tag}
          </small>
        ))}
      </div>
    </>
  );
}

type ReaderProps = ViewProps & {
  openPanel: (panel: Panel) => void;
  meeting: DesktopMeetingDetails;
  path: string;
  tab: Tab;
  revision: number;
  recheck: () => void;
  speaker?: string;
  show: ShowSpeaker;
};
function Reader({
  account,
  item,
  session,
  meeting,
  path,
  tab,
  revision,
  recheck,
  eventId,
  noteQuery,
  speaker,
  show,
  openPanel,
}: ReaderProps) {
  const message = [meeting.captureNotice, meeting.recoveryNotice]
    .filter(Boolean)
    .join(" ");
  return (
    <>
      {message ? <Notice>{message}</Notice> : null}
      <div className="meeting-content" data-split={tab === "Side by side"}>
        {tab === "Notes" || tab === "Side by side" ? (
          <Notes
            item={item}
            meeting={meeting}
            session={session}
            path={path}
            initialQuery={noteQuery}
          />
        ) : null}
        {tab === "Transcript" || tab === "Side by side" ? (
          <Timeline
            key={revision}
            meetingUrl={session.endpoints.portal + path}
            eventId={speaker ? undefined : eventId}
            recheck={recheck}
            account={account}
            item={item}
            meeting={meeting}
            speaker={speaker}
          />
        ) : null}
        {tab === "People" ? (
          <People
            share={
              supportsSharing(meeting) ? () => openPanel("sharing") : undefined
            }
            session={session}
            path={path}
            key={revision}
            meeting={meeting}
            account={account}
            item={item}
            show={show}
          />
        ) : null}
      </div>
    </>
  );
}

function Header({
  meeting,
  source,
  session,
  back,
  account,
  recording,
  item,
  path,
  tab,
  options,
  select,
  saved,
  refresh,
  openPanel,
  fromAsk,
  openAsk,
}: ActionProps & {
  openPanel: (panel: Panel) => void;
  meeting?: DesktopMeetingDetails;
  source?: string;
  session: Session;
  back: () => void;
  account: LibraryAccount;
  recording: boolean;
  item: MeetingKey;
  path: string;
  tab: Tab;
  options: Tab[];
  select: (value: Tab) => void;
  saved: (receipt: PersonalMeetingReceipt) => void;
  refresh: () => void;
}) {
  const liveId =
    meeting && !meeting.personal && isLive(meeting.status)
      ? meeting.meetingId
      : undefined;
  const livePath = liveId
    ? "/live/" +
      encodeURIComponent(item.serverId) +
      "/" +
      encodeURIComponent(liveId)
    : undefined;
  return (
    <div className="meeting-header">
      <div className="row reader-actions">
        <BackButton back={back} label={fromAsk ? "Back to Ask" : undefined} />
        <button
          className="icon push"
          aria-label="Refresh meeting"
          title="Refresh meeting"
          onClick={refresh}
        >
          <IconRefresh />
        </button>
        {meeting && !recording ? (
          <>
            <ManageMeeting
              meeting={meeting}
              item={item}
              account={account}
              path={path}
              saved={saved}
              session={session}
              refresh={refresh}
            />
            <ExportButton account={account} item={item} meeting={meeting} />
          </>
        ) : null}
        <PortalLink session={session} path={livePath ?? path}>
          {livePath ? "Open live meeting" : "Open in Chronote"}
        </PortalLink>
      </div>
      {meeting ? (
        <>
          <MeetingMeta
            meeting={meeting}
            source={source}
            openPanel={openPanel}
            openAsk={openAsk}
          />
          <Tabs<Tab> options={options} value={tab} select={select}>
            <ListenButton />
          </Tabs>
        </>
      ) : null}
    </div>
  );
}

function readerTabs(
  wide: boolean,
  meeting: DesktopMeetingDetails | undefined,
  selected: Tab | undefined,
  narrowTab: Tab,
) {
  const options: Tab[] = ["Notes", "Transcript", "People"];
  if (wide && meeting?.transcriptEnabled && meeting.notes.trim())
    options.push("Side by side");
  const defaultTab = meeting && isLive(meeting.status) ? "Transcript" : "Notes";
  const tab =
    selected === "Side by side" && !wide && meeting?.transcriptEnabled
      ? narrowTab
      : selected && options.includes(selected)
        ? selected
        : defaultTab;

  return { options, tab };
}

function ReaderStatus({
  error,
  loading,
  refresh,
}: {
  error: string;
  loading: boolean;
  refresh: () => void;
}) {
  if (error)
    return (
      <div className="blank" role="alert">
        <p>{error}</p>
        <button className="secondary-button" onClick={refresh}>
          Try again
        </button>
      </div>
    );
  if (!loading) return null;
  return (
    <div className="blank" role="status">
      Opening meeting…
    </div>
  );
}

export function MeetingView(props: ViewProps) {
  const { meeting, saved, error, revision, refresh, recheck, reload } =
    useDetail(props);
  const [selected, setSelected] = useState<Tab | undefined>(
    props.eventId ? "Transcript" : undefined,
  );
  const [speaker, setSpeaker] = useState<string>();
  const [panel, openPanel] = useState<Panel>();
  const [receipt, setReceipt] = useState<CorrectionReceipt>();
  function closePanel(reloadData: boolean, result?: CorrectionReceipt) {
    if (panel === "corrections" && reloadData) select("Notes");
    openPanel(undefined);
    setReceipt(result);
    if (reloadData) reload();
  }
  function select(next: Tab) {
    setSpeaker(undefined);
    setSelected(next);
  }
  function show(name: string) {
    setSpeaker(name);
    setSelected("Transcript");
  }
  const { container, wide, narrowTab, rememberPane } = useWideReader();
  const path = meetingPath(props.item.serverId, props.item.id);
  const { options, tab } = readerTabs(wide, meeting, selected, narrowTab);
  return (
    <section
      className="meeting-view"
      ref={container}
      onFocusCapture={rememberPane}
      onPointerDownCapture={rememberPane}
      onWheelCapture={rememberPane}
    >
      <Playback
        account={props.account}
        item={props.item}
        session={props.session}
        path={path}
        enabled={Boolean(
          meeting?.audioAvailable &&
          !isLive(meeting.status) &&
          !props.recording,
        )}
      >
        {panel && meeting ? (
          <MeetingPanel
            {...props}
            path={path}
            meeting={meeting}
            channel={panel}
            close={closePanel}
          />
        ) : (
          <>
            <Header
              {...props}
              openPanel={openPanel}
              path={path}
              meeting={meeting}
              options={options}
              tab={tab}
              select={select}
              refresh={refresh}
              saved={(change) => {
                saved(change);
                setReceipt(undefined);
              }}
            />
            {receipt ? (
              <SavedNotice
                receipt={receipt}
                latest={meeting?.delivery}
                refresh={reload}
                dismiss={() => setReceipt(undefined)}
              />
            ) : null}
            <ReaderStatus error={error} loading={!meeting} refresh={refresh} />
            {meeting ? (
              <Reader
                openPanel={openPanel}
                {...props}
                noteQuery={selected ? undefined : props.noteQuery}
                path={path}
                meeting={meeting}
                tab={tab}
                revision={revision}
                recheck={recheck}
                speaker={speaker}
                show={show}
              />
            ) : null}
          </>
        )}
      </Playback>
    </section>
  );
}
