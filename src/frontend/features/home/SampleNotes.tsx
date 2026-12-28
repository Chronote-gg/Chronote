import { Button } from "@bitrate-labs/design-system/ui/button";
import { Modal, Tabs } from "@mantine/core";
import {
  IconArrowRight,
  IconArrowUpRight,
  IconBrandDiscordFilled,
  IconCheck,
  IconHash,
  IconHeadphones,
  IconMoon,
  IconSun,
} from "@tabler/icons-react";
import type { RefObject } from "react";
import { campaign, samples, type SampleMeeting } from "./sampleMeetings";
import styles from "./Landing.module.css";

export function SourceIcon({ source }: { source: string }) {
  const personal = source === "Personal";
  const club = source === campaign.source;
  const Icon = club ? IconMoon : personal ? IconHeadphones : IconSun;
  return (
    <span
      aria-hidden="true"
      className={styles.badge}
      data-source={club ? "club" : personal ? "personal" : "sunset"}
    >
      <Icon size={17} stroke={1.7} />
    </span>
  );
}

type OpenSample = (meeting: SampleMeeting | "all") => void;
export function RecentExamples({
  open,
  all = false,
}: {
  open: OpenSample;
  all?: boolean;
}) {
  return (
    <section
      className={styles.meetings}
      aria-label={all ? "Example meetings" : "Recent meetings"}
      data-all={all}
    >
      {!all && (
        <div className={styles.heading}>
          <h2>Recent meetings</h2>
          <Button
            variant="link"
            aria-label="View all meetings"
            onClick={() => open("all")}
          >
            View all <IconArrowRight size={16} />
          </Button>
        </div>
      )}
      {(all ? samples : samples.slice(0, 3)).map((m) => (
        <Button
          key={m.title}
          variant="ghost"
          className={styles.record}
          onClick={() => open(m)}
        >
          <SourceIcon source={m.source} />
          <span className={styles.label}>
            <strong>{m.title}</strong>
            <span>
              {m.source}
              <span className={styles.duration}> · {m.duration}</span>
            </span>
          </span>
          <span className={styles.when}>{m.when}</span>
        </Button>
      ))}
    </section>
  );
}

function Notes({ meeting }: { meeting: SampleMeeting }) {
  return (
    <div className={styles.notes}>
      <h3>Recap</h3>
      <ul>
        {meeting.recap.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <h3>Next steps</h3>
      <p>
        <span>@{meeting.next[0]}</span> {meeting.next[1]}
      </p>
    </div>
  );
}

export function SampleTranscript({
  meeting,
  selected,
}: {
  meeting: SampleMeeting;
  selected?: string;
}) {
  return (
    <ol className={styles.lines} aria-label="Transcript">
      {meeting.lines.map(([stamp, name, text]) => (
        <li key={stamp} data-selected={stamp === selected}>
          <span>{stamp}</span> <strong>{name}</strong>
          <p>{text}</p>
        </li>
      ))}
    </ol>
  );
}

export function DiscordNotes({
  open,
  anchor,
}: {
  open: OpenSample;
  anchor: RefObject<HTMLElement | null>;
}) {
  return (
    <section
      className={styles.discord}
      id="discord-notes"
      tabIndex={-1}
      ref={anchor}
      aria-label="Meeting notes in Discord"
    >
      <div className={styles.channel}>
        <IconHash size={19} />
        meeting-notes
        <IconBrandDiscordFilled size={21} aria-label="Discord" />
      </div>
      <div className={styles.message}>
        <div className={styles.author}>
          <img
            alt=""
            width={36}
            height={36}
            src="/meeting_notes_original_logo.png"
          />
          Chronote
          <span>
            <IconCheck size={12} stroke={3} />
            APP
          </span>
          <time>8:42 PM</time>
        </div>
        <div className={styles.embed}>
          <div className={styles.session}>
            <h2>{campaign.title}</h2>
            <span>
              #{campaign.channel} · {campaign.duration}
            </span>
          </div>
          <Notes meeting={campaign} />
        </div>
        <Button variant="secondary" onClick={() => open(campaign)}>
          Open meeting <IconArrowUpRight size={16} />
        </Button>
      </div>
    </section>
  );
}

export function SampleDialog({
  meeting,
  open,
  close,
}: {
  meeting: SampleMeeting | "all";
  open: OpenSample;
  close: () => void;
}) {
  const all = meeting === "all";
  return (
    <Modal
      opened
      onClose={close}
      size="lg"
      title={all ? "All meetings" : meeting.title}
      centered
      classNames={{
        content: styles.dialog,
        header: styles.dialogHeader,
        title: styles.dialogTitle,
      }}
    >
      {all ? (
        <RecentExamples open={open} all />
      ) : (
        <>
          <div className={styles.metadata}>
            <SourceIcon source={meeting.source} />
            {meeting.source} {meeting.channel && " · #" + meeting.channel} ·{" "}
            {meeting.duration}
          </div>
          <Tabs defaultValue="notes">
            <Tabs.List>
              <Tabs.Tab value="notes">Notes</Tabs.Tab>
              <Tabs.Tab value="transcript">Transcript</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="notes">
              <Notes meeting={meeting} />
            </Tabs.Panel>
            <Tabs.Panel value="transcript">
              <SampleTranscript meeting={meeting} />
            </Tabs.Panel>
          </Tabs>
          <Button
            variant="link"
            className={styles.all}
            onClick={() => open("all")}
          >
            All meetings
          </Button>
        </>
      )}
    </Modal>
  );
}
