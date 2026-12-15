import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  type RefObject,
} from "react";
import type { DesktopTurn } from "../../../src/types/desktopMeetings";
import { activePlaybackRows } from "../../../src/utils/meetingPlayback";
import { usePlayback } from "./Playback";

function showLine(feed: HTMLElement, line: Element) {
  const row = line.getBoundingClientRect();
  const view = feed.getBoundingClientRect();
  if (row.top < view.top || row.bottom > view.bottom) {
    line.scrollIntoView({
      block: row.height > view.height ? "start" : "center",
    });
  }
}

export function useTurnPlayback(
  feed: RefObject<HTMLDivElement | null>,
  all: DesktopTurn[],
  visible: DesktopTurn[],
  searching: boolean,
) {
  const player = usePlayback();
  const [detached, setDetached] = useState(false);
  const request = player?.playFrom;
  const position = player?.position;
  const open = player?.open;
  useLayoutEffect(() => {
    if (!open) setDetached(false);
  }, [open]);
  const voice = useMemo(
    () => (open ? all.filter((turn) => turn.type === "voice") : []),
    [all, open],
  );
  const playing =
    position === undefined ? [] : activePlaybackRows(voice, position);
  const first = visible.find((turn) => playing.includes(turn.id))?.id;
  const playFrom = useCallback(
    (seconds: number) => {
      setDetached(false);
      request?.(seconds);
    },
    [request],
  );
  useLayoutEffect(() => {
    const pane = feed.current;
    if (!pane || !first || detached || searching) return;
    const line = pane.querySelector('[data-playing="true"]');
    if (!line) return;
    const reveal = () => showLine(pane, line);
    const resize = new ResizeObserver(reveal);
    reveal();
    resize.observe(pane);
    return () => resize.disconnect();
  }, [first, feed, detached, searching, visible]);

  function onScroll(pane: HTMLElement) {
    if (!first || searching || detached) return;
    const row = pane
      .querySelector('[data-playing="true"]')
      ?.getBoundingClientRect();
    const view = pane.getBoundingClientRect();
    if (row && (row.bottom <= view.top || row.top >= view.bottom))
      setDetached(true);
  }
  return {
    playing,
    pause: player?.pause,
    position,
    end: player?.end,
    playFrom: request ? playFrom : undefined,
    onScroll,
    watching: Boolean(first),
    returnToLine: detached && first ? () => setDetached(false) : undefined,
  };
}
