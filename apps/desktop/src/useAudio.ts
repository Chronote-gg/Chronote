import { useEffect, useRef, useState } from "react";
import { formatError, invoke } from "./desktopBridge";
import type { SourceSignal } from "./RecorderPanel";
import { useNativeEvent } from "./useNativeEvent";

type Device = {
  id: string;
  name: string;
  direction: "input" | "output";
  isDefaultCommunications: boolean;
};
type Level = {
  sourceId: string;
  peakLevel: number;
  rmsLevel: number;
  sampleCount: number;
  updatedAtEpochMs: number;
};
const defaultNames = {
  input: "Default communications microphone",
  output: "Default communications output",
};

const frameMillis = 200;
const frameCount = 100;
type LevelReading = Level & { lastSound: number };
type Levels = Record<string, LevelReading>;
type Sample = { tick: number; mic: number; system: number };
type AudioFrame = {
  levels: Levels;
  now: number;
  history: Sample[];
  warm: boolean;
};
const idle: AudioFrame = { levels: {}, now: 0, history: [], warm: false };

function amplitude(signal: Level | undefined, now: number) {
  if (!signal?.sampleCount || now - signal.updatedAtEpochMs > frameMillis * 2)
    return 0;
  return Math.max(0, Math.min(1, signal.peakLevel));
}

function takeFrame(
  last: AudioFrame,
  levels: Levels,
  now: number,
  start: number,
): AudioFrame {
  const tick = Math.floor(now / frameMillis);
  const history = last.history.filter(
    (item) => item.tick > tick - frameCount && item.tick < tick,
  );
  history.push({
    tick,
    mic: amplitude(levels.owner_mic, now),
    system: amplitude(levels.system_output, now),
  });
  return { history, now, levels, warm: now - start > 3000 };
}

function useLevels(active: boolean) {
  const buffer = useRef<Levels>({});
  const [frame, setFrame] = useState(idle);
  useNativeEvent<Level>("recording-source-signal", active, (signal) => {
    const previous = buffer.current[signal.sourceId];
    const lastSound =
      signal.rmsLevel >= 0.01
        ? signal.updatedAtEpochMs
        : (previous?.lastSound ?? 0);
    buffer.current[signal.sourceId] = { ...signal, lastSound };
  });
  useEffect(() => {
    if (!active) {
      setFrame(idle);
      return;
    }
    const start = Date.now();
    // Keep only recent signal peaks for the display, never audio samples.
    // The clock also clears stale meters if both devices stop sending events.
    const timer = window.setInterval(() => {
      const now = Date.now();
      const levels = { ...buffer.current };
      setFrame((previous) => takeFrame(previous, levels, now, start));
    }, frameMillis);
    return () => {
      window.clearInterval(timer);
      buffer.current = {};
    };
  }, [active]);
  return frame;
}

function statusFor(
  loaded: boolean,
  available: boolean,
  active: boolean,
  signal: LevelReading | undefined,
  frame: AudioFrame,
): SourceSignal["status"] {
  if (active && signal?.sampleCount) {
    if (frame.now - signal.updatedAtEpochMs > 2000) return "unavailable";
    return frame.now - signal.lastSound > 2500 ? "silent" : "recording";
  }
  if (!loaded) return "checking";
  if (!available || frame.warm) return "unavailable";
  return active ? "checking" : "ready";
}

export function useAudio(active: boolean) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const frame = useLevels(active);
  const { levels, history } = frame;
  useEffect(() => {
    let current = true;
    setLoaded(false);
    setError(null);
    void invoke<Device[]>("list_audio_devices")
      .then((list) => {
        if (current) setDevices(list);
      })
      .catch((err) => {
        if (current)
          setError(formatError(err, "Audio devices could not be listed."));
      })
      .finally(() => {
        if (current) setLoaded(true);
      });
    return () => {
      current = false;
    };
  }, [revision]);

  const inputs = devices.filter((device) => device.direction === "input");
  const outputs = devices.filter((device) => device.direction === "output");
  function source(
    direction: Device["direction"],
    list: Device[],
    id: string,
    level?: LevelReading,
  ): SourceSignal {
    const mic = direction === "input";
    const chosen = list.find((device) =>
      id ? device.id === id : device.isDefaultCommunications,
    );
    const status = statusFor(
      loaded,
      id ? Boolean(chosen) : list.length > 0,
      active,
      level,
      frame,
    );
    return {
      id: mic ? "mic" : "system",
      label: mic ? "Mic" : "System/Other",
      detail:
        chosen?.name ?? (id ? "Device disconnected" : defaultNames[direction]),
      level:
        level && status === "recording"
          ? Math.max(0, Math.min(1, level.peakLevel))
          : null,
      status,
    };
  }
  const signals = [
    source("input", inputs, input, levels.owner_mic),
    source("output", outputs, output, levels.system_output),
  ];
  return {
    signals,
    history,
    inputs,
    outputs,
    input,
    output,
    setInput,
    setOutput,
    loaded,
    error,
    refresh: () => setRevision((n) => n + 1),
  };
}
export type AudioSettings = ReturnType<typeof useAudio>;
