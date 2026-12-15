import { useCallback, useEffect, useRef, useState } from "react";
import type {
  DesktopMeetingDetails,
  PersonalMeetingReceipt,
} from "../../../src/types/desktopMeetings";
import {
  isLive,
  libraryError,
  readMeetings,
  type LibraryAccount,
  type MeetingKey,
} from "./library";

const minute = 60_000;

function watchSchedule() {
  const liveUntil = Date.now() + 120 * minute;
  let processingUntil: number | undefined;
  return (status: string) => {
    const now = Date.now();
    if (isLive(status)) return now < liveUntil ? 30_000 : 0;
    if (status !== "processing") return;
    // A long capture should still get a full window to finish its notes.
    processingUntil ??= now + 15 * minute;
    return now < processingUntil ? 7_500 : 0;
  };
}

export function useDetail({
  account,
  item,
}: {
  account: LibraryAccount;
  item: MeetingKey;
}) {
  const [meeting, setMeeting] = useState<DesktopMeetingDetails>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const { serverId, id } = item;
  const check = useRef<() => void>(undefined);
  const recheck = useCallback(() => check.current?.(), []);
  useEffect(() => {
    let active = true;
    let timer: number;
    const schedule = watchSchedule();
    setError("");
    function fail(message: string) {
      setMeeting(undefined);
      setError(message);
    }
    async function load() {
      window.clearTimeout(timer);
      check.current = undefined;
      try {
        const result = await readMeetings(account, "detail", { serverId, id });
        if (!active) return;
        account.observed({ serverId, id }, result);
        const delay = schedule(result.status);
        if (delay === 0) {
          fail(
            "Automatic checks have paused. Refresh to see the latest meeting status.",
          );
          return;
        }
        setMeeting(result);
        if (delay) {
          check.current = () => void load();
          timer = window.setTimeout(check.current, delay);
        }
      } catch (reason) {
        if (active) fail(libraryError(reason));
      }
    }
    void load();
    return () => {
      active = false;
      check.current = undefined;
      window.clearTimeout(timer);
    };
  }, [account, id, serverId, revision]);
  function saved(receipt: PersonalMeetingReceipt) {
    account.changed(item, receipt);
    setMeeting((current) =>
      current
        ? { ...current, ...receipt, notesVersion: receipt.edit.notesVersion }
        : current,
    );
  }
  return {
    meeting,
    saved,
    error,
    recheck,
    revision,
    refresh: () => setRevision((n) => n + 1),
    reload: () => {
      setMeeting(undefined);
      setRevision((n) => n + 1);
    },
  };
}
