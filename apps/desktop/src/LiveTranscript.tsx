import { useEffect, useState } from "react";
import {
  IconBroadcast,
  IconBroadcastOff,
  IconClock,
  IconCloudOff,
  IconRefresh,
} from "@tabler/icons-react";
import type { DesktopTurn } from "../../../src/types/desktopMeetings";
import { libraryError, readMeetings, type LibraryAccount } from "./library";
import { mergeTurns, Transcript } from "./Transcript";

const interruptions = {
  connection: {
    Icon: IconCloudOff,
    message: "Check your connection, then try again.",
  },
  unavailable: {
    Icon: IconBroadcastOff,
    message: "The call may have ended or your access may have changed.",
  },
  rate_limited: { Icon: IconClock, message: libraryError("rate_limited") },
};
type Interruption = keyof typeof interruptions;

export function Interrupted({
  cause,
  retry,
}: {
  cause: Interruption;
  retry: () => void;
}) {
  const { Icon, message } = interruptions[cause];
  return (
    <div className="blank live-interruption" role="status">
      <Icon aria-hidden="true" />
      <h2>Live updates paused</h2>
      <p>{message}</p>
      <button type="button" className="secondary-button" onClick={retry}>
        <IconRefresh aria-hidden="true" />
        Retry
      </button>
    </div>
  );
}

export function DiscordLive({
  account,
  serverId,
  meetingId,
  recheck,
}: {
  recheck: () => void;
  account: LibraryAccount;
  serverId: string;
  meetingId: string;
}) {
  const [turns, setTurns] = useState<DesktopTurn[]>([]);
  const [issue, setIssue] = useState<Interruption>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    let cursor: string | undefined;
    let timer: number;
    setTurns([]);
    setIssue(undefined);
    async function update() {
      try {
        const page = await readMeetings(account, "live", {
          serverId,
          meetingId,
          afterEventId: cursor,
        });
        if (!active) return;
        setTurns((old) => mergeTurns(old, page.events));
        cursor = page.nextAfterEventId ?? page.events.at(-1)?.id ?? cursor;
        timer = window.setTimeout(
          () => void update(),
          page.hasMore ? 1750 : 6000,
        );
      } catch (reason) {
        if (!active) return;
        setTurns([]);
        if (reason === "live_unavailable" || reason === "meeting_unavailable") {
          setIssue("unavailable");
          recheck();
        } else {
          setIssue(reason === "rate_limited" ? "rate_limited" : "connection");
        }
      }
    }
    void update();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [account, meetingId, recheck, revision, serverId]);
  if (issue)
    return (
      <Interrupted cause={issue} retry={() => setRevision((n) => n + 1)} />
    );
  return (
    <Transcript
      live
      turns={turns}
      empty={
        <div className="blank">
          <IconBroadcast />
          <h2>Listening for speech</h2>
          <p>You'll see new lines as the meeting continues.</p>
        </div>
      }
    />
  );
}
