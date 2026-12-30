import { Button } from "@bitrate-labs/design-system/ui/button";
import { useComputedColorScheme } from "@mantine/core";
import {
  IconArrowRight,
  IconChevronRight,
  IconHeadphones,
  IconUpload,
} from "@tabler/icons-react";
import { Link, useSearch } from "@tanstack/react-router";
import { useEffect } from "react";
import { isPersonalMeeting } from "../../utils/meetingOwnership";
import { MeetingSourceIcon } from "../components/MeetingSources";
import { PortalLoading } from "../components/PortalLoading";
import { useGuildContext } from "../contexts/GuildContext";
import {
  RECENT_MEETING_LIMIT,
  useMeetingBrowseContext,
} from "../contexts/MeetingBrowseContext";
import { PortalQuestion } from "../features/home/PortalQuestion";
import { meetingBrowseSearchSchema } from "../utils/meetingBrowseSearch";
import { formatDateTimeLabel } from "../utils/meetingLibrary";
import type { MeetingListItem } from "./library/types";
import styles from "../features/home/PortalHome.module.css";

const ranges = [
  { range: "today", label: "Today" },
  { range: "7", label: "7 days" },
  { range: "30", label: "30 days" },
] as const;

function RecentHeader() {
  const { range = "7" } = useSearch({ from: "/portal/" });
  return (
    <div className={styles.heading}>
      <h1>Recent meetings</h1>
      <nav aria-label="Meeting date range" className={styles.range}>
        {ranges.map((item) => (
          <Link
            key={item.range}
            to="/portal"
            search={{ range: item.range }}
            replace
            resetScroll={false}
            aria-current={range === item.range ? "true" : undefined}
          >
            {item.label}
          </Link>
        ))}
      </nav>
      <Link
        to="/portal/meetings"
        search={meetingBrowseSearchSchema.parse({})}
        className={styles.all}
        aria-label="View all meetings"
      >
        View all <IconArrowRight size={17} />
      </Link>
    </div>
  );
}

function RecentMeeting({ meeting }: { meeting: MeetingListItem }) {
  const { sources } = useMeetingBrowseContext();
  const {
    serverId,
    id,
    channelLabel,
    title,
    summarySentence,
    timestamp,
    dateLabel,
    recencyLabel,
    durationLabel,
  } = meeting;
  if (!serverId) return null;
  const source = sources.find((g) => g.id === serverId);
  const personal = isPersonalMeeting({ guildId: serverId });
  const name =
    source?.name ??
    meeting.serverName ??
    (personal ? "Personal" : meeting.channelLabel);
  return (
    <Link
      to="/portal/meetings"
      search={meetingBrowseSearchSchema.parse({
        meetingServerId: serverId,
        meetingId: id,
      })}
      className={styles.meeting}
    >
      {!personal ? (
        <MeetingSourceIcon source={source ?? { id: serverId, name }} />
      ) : (
        <span className={styles.personal}>
          <IconHeadphones size={19} />
        </span>
      )}
      <span className={styles.title}>
        <strong>{title}</strong>
        <span className={styles.meta}>
          {name}
          {source && !title.includes(meeting.channelName) && (
            <> · {channelLabel}</>
          )}
        </span>
      </span>
      <span className={summarySentence ? styles.summary : styles.tags}>
        {summarySentence || meeting.tags.join(" · ")}
      </span>
      <span className={styles.when}>
        <time dateTime={timestamp} title={formatDateTimeLabel(timestamp)}>
          {recencyLabel ?? dateLabel}
        </time>
        <span>{durationLabel}</span>
      </span>
      <IconChevronRight size={16} className={styles.arrow} />
    </Link>
  );
}

function Recents() {
  const { items, isLoading, error, refresh, hasMore, loadMore, isFetching } =
    useMeetingBrowseContext();
  if (isLoading) return <PortalLoading region="meetings" />;
  if (error && !items.length)
    return (
      <div role="alert" className={styles.state}>
        Couldn’t load meetings.
        <Button
          variant="link"
          disabled={isFetching}
          onClick={() => void refresh()}
        >
          Try again
        </Button>
      </div>
    );
  if (!items.length)
    return (
      <div role="status" className={styles.state}>
        {hasMore ? (
          <Button variant="link" disabled={isFetching} onClick={loadMore}>
            Check more meetings
          </Button>
        ) : (
          <span>No meetings in this period.</span>
        )}
      </div>
    );
  return (
    <div className={styles.list}>
      {items.slice(0, RECENT_MEETING_LIMIT).map((meeting) => (
        <RecentMeeting
          key={meeting.serverId + ":" + meeting.id}
          meeting={meeting}
        />
      ))}
      {error && (
        <Button variant="link" disabled={isFetching} onClick={loadMore}>
          Retry loading more meetings
        </Button>
      )}
    </div>
  );
}

function QuestionSection() {
  const {
    selectedGuildId,
    setSelectedGuildId,
    guilds,
    error,
    refresh,
    loading,
  } = useGuildContext();
  const { items, isLoading } = useMeetingBrowseContext();
  const recent = items.find(
    (item) => item.serverId && !item.serverId.startsWith("personal:"),
  );
  const server =
    guilds.find((g) => g.id === selectedGuildId) ??
    guilds.find((g) => g.id === recent?.serverId) ??
    guilds.find((g) => g.canBrowse !== false) ??
    guilds[0];
  const waiting = !selectedGuildId && isLoading && guilds.length > 1;
  useEffect(() => {
    if (!waiting && server && server.id !== selectedGuildId)
      setSelectedGuildId(server.id);
  }, [selectedGuildId, server, setSelectedGuildId, waiting]);
  return (
    <>
      <PortalQuestion server={server} />
      {error ? (
        <div role="alert" className={styles.state}>
          Couldn’t load servers.
          <Button variant="link" onClick={() => void refresh()}>
            Try again
          </Button>
        </div>
      ) : (
        !loading &&
        !server && (
          <div className={styles.start}>
            <Link to="/portal/upload">
              <IconUpload size={17} />
              Upload media
            </Link>
            <Link to="/portal/select-server">
              Connect a server <IconArrowRight size={16} />
            </Link>
          </div>
        )
      )}
    </>
  );
}

export default function PortalHome() {
  const dark = useComputedColorScheme("dark") === "dark";
  return (
    <div
      data-brand="chronote"
      data-testid="portal-home"
      className={styles.home + (dark ? " dark" : "")}
    >
      <section aria-label="Recent meetings" className={styles.recents}>
        <RecentHeader />
        <Recents />
      </section>
      <QuestionSection />
    </div>
  );
}
