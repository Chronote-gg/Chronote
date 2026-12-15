import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  IconHeadphones,
  IconPlayerPlayFilled,
  IconPlayerPauseFilled,
  IconRewindBackward10,
  IconRewindForward10,
  IconVolume,
  IconVolumeOff,
  IconX,
} from "@tabler/icons-react";
import { invoke } from "./desktopBridge";
import type { LibraryAccount, MeetingKey } from "./library";
import type { Session } from "./session";
import { ApprovalButton, Dialog, PortalLink } from "./StudioParts";
import "./playback.css";

type Cue = { at: number; play: boolean };
type Source = { id: string; audioStartOffsetSeconds: number };
type Controls = {
  playFrom: (seconds: number) => void;
  position?: number;
  end?: number;
  pause?: () => void;
  open: boolean;
  close: () => void;
};
const PlaybackContext = createContext<Controls | null>(null);
export const usePlayback = () => useContext(PlaybackContext);
type Props = {
  account: LibraryAccount;
  item: MeetingKey;
  path: string;
  session: Session;
  enabled: boolean;
  children: ReactNode;
};

export function Playback({
  enabled,
  children,
  session,
  path,
  account,
  item,
}: Props) {
  const [cue, setCue] = useState<Cue>();
  const [position, setPosition] = useState<number>();
  const [end, setEnd] = useState<number>();
  const audio = useRef<HTMLAudioElement>(null);
  const [paused, setPaused] = useState(true);
  const pause = useCallback(() => audio.current?.pause(), []);
  const allowed = Boolean(session.user?.scopes.includes("audio:read"));
  const playFrom = useCallback(
    (at: number) => setCue({ at, play: allowed }),
    [allowed],
  );
  const close = useCallback(() => {
    setCue(undefined);
    setPosition(undefined);
    setPaused(true);
    setEnd(undefined);
  }, []);
  useEffect(() => {
    if (!enabled) close();
  }, [enabled, close]);
  const open = Boolean(cue);
  const value = useMemo(
    () =>
      enabled
        ? {
            playFrom,
            position,
            open,
            close,
            end,
            pause: paused ? undefined : pause,
          }
        : null,
    [enabled, playFrom, position, open, close, end, paused, pause],
  );
  return (
    <PlaybackContext.Provider value={value}>
      {children}
      {enabled && cue ? (
        allowed ? (
          <Player
            account={account}
            item={item}
            cue={cue}
            update={setPosition}
            audio={audio}
            paused={paused}
            setPaused={setPaused}
            setEnd={setEnd}
            close={close}
            fallback={<BrowserAudio session={session} path={path} />}
          />
        ) : (
          <Dialog
            title="Listen in Desktop"
            close={() => {
              void session.cancelApproval("playback");
              close();
            }}
          >
            <p>
              To play recordings here, approve audio access in your browser with
              the same Chronote account. Your meeting permissions still apply.
            </p>
            {session.warning ? (
              <p role="alert" className="error">
                {session.warning}
              </p>
            ) : null}
            <div className="row wrap player-choice">
              {session.waiting !== "playback" ? (
                <BrowserAudio session={session} path={path} />
              ) : null}
              <ApprovalButton session={session} kind="playback" />
            </div>
          </Dialog>
        )
      ) : null}
    </PlaybackContext.Provider>
  );
}

function BrowserAudio({ session, path }: Pick<Props, "session" | "path">) {
  return (
    <PortalLink session={session} path={path}>
      Listen in browser
    </PortalLink>
  );
}

export function ListenButton() {
  const player = usePlayback();
  if (!player) return null;
  return (
    <button
      className="push listen"
      aria-expanded={player.open}
      onClick={() => (player.open ? player.close() : player.playFrom(0))}
    >
      <IconHeadphones size={17} /> Listen
    </button>
  );
}

export function PlayFromButton({
  at,
  label,
  playFrom,
  pause,
  tabIndex,
  className = "icon",
}: {
  at: number;
  label: string;
  playFrom?: (seconds: number) => void;
  pause?: () => void;
  tabIndex?: number;
  className?: string;
}) {
  if (!playFrom) return null;
  const Icon = pause ? IconPlayerPauseFilled : IconPlayerPlayFilled;
  return (
    <button
      type="button"
      className={className}
      title={pause ? "Pause" : "Play from here"}
      aria-label={(pause ? "Pause " : "Play ") + label}
      tabIndex={tabIndex}
      onClick={pause ?? (() => playFrom(at))}
    >
      <Icon aria-hidden="true" />
    </button>
  );
}

export function clock(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const pad = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  return [
    hours ? String(hours) : "",
    pad(Math.floor(total / 60) % 60),
    pad(total % 60),
  ]
    .filter(Boolean)
    .join(":");
}

function release(id: string) {
  void invoke("close_recording_audio", { id }).catch(() => undefined);
}

type PlayerProps = Pick<Props, "account" | "item"> & {
  cue: Cue;
  audio: RefObject<HTMLAudioElement | null>;
  paused: boolean;
  setPaused: (value: boolean) => void;
  setEnd: (value?: number) => void;
  update: (at?: number) => void;
  close: () => void;
  fallback: ReactNode;
};
type Problem = "denied" | "unavailable";
function useSource({ account, item, update, audio }: PlayerProps) {
  const { apiBaseUrl, userId } = account;
  const { serverId, id } = item;
  const [revision, setRevision] = useState(0);
  const [offset, setOffset] = useState<number>();
  const [problem, setProblem] = useState<Problem>();
  useEffect(() => {
    const element = audio.current;
    if (!element) return;
    let active = true;
    let handle: string | undefined;
    async function load(target: HTMLAudioElement) {
      try {
        const source = await invoke<Source>("open_recording_audio", {
          apiBaseUrl,
          userId,
          meeting: { serverId, id },
        });
        if (!active) return release(source.id);
        handle = source.id;
        const local = window.__TAURI__?.core.convertFileSrc(
          source.id,
          "chronote-audio",
        );
        if (!local) throw Error();
        target.src = local;
        setOffset(source.audioStartOffsetSeconds);
      } catch (error) {
        if (active)
          setProblem(error === "audio_denied" ? "denied" : "unavailable");
      }
    }
    // A discarded render must not open a second native stream.
    queueMicrotask(() => {
      if (active) void load(element);
    });
    return () => {
      active = false;
      element.pause();
      element.removeAttribute("src");
      element.load();
      if (handle) release(handle);
    };
  }, [apiBaseUrl, userId, serverId, id, revision, audio]);
  function retry() {
    setProblem(undefined);
    setOffset(undefined);
    update(undefined);
    setRevision((n) => n + 1);
  }
  return { audio, offset, problem, setProblem, retry };
}

function Player(props: PlayerProps) {
  // WebView2 can reuse previously decoded audio in the same document. Give the
  // media element its own empty document and discard that document on close.
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const attach = useCallback((frame: HTMLIFrameElement | null) => {
    setTarget(frame?.contentDocument?.body ?? null);
  }, []);
  return (
    <section aria-label="Recording player" className="player row">
      <iframe
        ref={attach}
        title="Recording audio"
        hidden
        sandbox="allow-same-origin"
      />
      {target ? <ControlsPanel {...props} target={target} /> : null}
    </section>
  );
}
function Transport({
  paused,
  toggle,
  time,
  duration,
  seek,
  speed,
  setSpeed,
  muted,
  toggleMute,
}: {
  paused: boolean;
  toggle: () => void;
  time: number;
  duration: number;
  seek: (seconds: number) => void;
  speed: string;
  setSpeed: (value: string) => void;
  muted: boolean;
  toggleMute: () => void;
}) {
  return (
    <>
      <button
        className="icon skip"
        aria-label="Back 10 seconds"
        disabled={!duration}
        onClick={() => seek(time - 10)}
      >
        <IconRewindBackward10 />
      </button>
      <button
        className="icon toggle-play"
        aria-label={paused ? "Play recording" : "Pause playback"}
        onClick={toggle}
      >
        {paused ? <IconPlayerPlayFilled /> : <IconPlayerPauseFilled />}
      </button>
      <button
        className="icon skip"
        aria-label="Forward 10 seconds"
        disabled={!duration}
        onClick={() => seek(time + 10)}
      >
        <IconRewindForward10 />
      </button>
      <span className="play-time">{clock(time)}</span>
      <input
        aria-label="Recording position"
        aria-valuetext={clock(time)}
        type="range"
        step={1}
        min={0}
        max={duration || 1}
        disabled={!duration}
        value={Math.min(time, duration)}
        onChange={(event) => seek(event.currentTarget.valueAsNumber)}
      />
      <span className="play-time total">
        {duration ? clock(duration) : "–:––"}
      </span>
      <select
        aria-label="Playback speed"
        value={speed}
        onChange={(event) => setSpeed(event.currentTarget.value)}
      >
        {["0.75", "1", "1.25", "1.5", "1.75", "2"].map((value) => (
          <option key={value} value={value}>
            {value}×
          </option>
        ))}
      </select>
      <button
        className="icon"
        aria-label={muted ? "Unmute playback" : "Mute playback"}
        onClick={toggleMute}
      >
        {muted ? <IconVolumeOff /> : <IconVolume />}
      </button>
    </>
  );
}

function ControlsPanel(props: PlayerProps & { target: HTMLElement }) {
  const { cue, update, close, fallback } = props;
  const { audio, offset, problem, setProblem, retry } = useSource(props);
  const { paused, setPaused, setEnd } = props;
  const [muted, setMuted] = useState(false);
  const [duration, setDuration] = useState(0);
  useEffect(() => {
    setEnd(
      offset !== undefined && duration > 0 ? offset + duration : undefined,
    );
  }, [duration, offset, setEnd]);
  const [time, setTime] = useState(0);
  const [speed, setSpeed] = useState("1");
  const play = useCallback(async () => {
    const target = audio.current;
    if (!target) return;
    try {
      await target.play();
    } catch {
      // A quick pause can cancel play() before audio starts. The media
      // element's error event handles actual decoding and network failures.
      setPaused(target.paused);
    }
  }, [audio, setPaused]);
  useEffect(() => {
    const target = audio.current;
    if (!target || offset === undefined) return;
    const start = Math.max(0, cue.at - offset);
    target.currentTime = start;
    setTime(start);
    update(start + offset);
    if (cue.play) void play();
  }, [cue, offset, audio, play, update]);
  useEffect(() => {
    const target = audio.current;
    if (target) target.playbackRate = Number(speed);
  }, [speed, audio, offset]);
  function seek(seconds: number) {
    if (audio.current)
      audio.current.currentTime = Math.max(0, Math.min(duration, seconds));
  }
  const ready = offset !== undefined;
  return (
    <>
      {createPortal(
        <audio
          ref={audio}
          hidden
          muted={muted}
          preload="metadata"
          onPause={() => setPaused(true)}
          onPlay={() => setPaused(false)}
          onError={(event) => {
            if (event.currentTarget.hasAttribute("src"))
              setProblem("unavailable");
          }}
          onDurationChange={(event) => {
            const length = event.currentTarget.duration;
            setDuration(Number.isFinite(length) ? length : 0);
          }}
          onTimeUpdate={(event) => {
            if (!ready || !event.currentTarget.hasAttribute("src")) return;
            const next = event.currentTarget.currentTime;
            setTime(next);
            update(next + offset);
          }}
        />,
        props.target,
      )}
      {problem ? (
        <div className="row wrap player-error">
          <span role="alert">
            {problem === "denied"
              ? "Recording access is unavailable."
              : "Couldn’t load the recording."}
          </span>
          <button className="quiet" onClick={retry}>
            Try again
          </button>
          {fallback}
        </div>
      ) : !ready ? (
        <span role="status">Opening recording…</span>
      ) : (
        <Transport
          paused={paused}
          toggle={() => (paused ? void play() : audio.current?.pause())}
          time={time}
          duration={duration}
          seek={seek}
          speed={speed}
          setSpeed={setSpeed}
          muted={muted}
          toggleMute={() => setMuted((value) => !value)}
        />
      )}
      <button className="icon push" aria-label="Close player" onClick={close}>
        <IconX />
      </button>
    </>
  );
}
