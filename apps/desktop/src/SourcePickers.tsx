import { IconMicrophone, IconHeadphones } from "@tabler/icons-react";
import type { AudioSettings } from "./useAudio";

function Picker({
  name,
  value,
  choices,
  disabled,
  choose,
  mic,
}: {
  name: string;
  value: string;
  choices: AudioSettings["inputs"];
  disabled: boolean;
  choose: (id: string) => void;
  mic?: boolean;
}) {
  const automatic = choices.find((item) => item.isDefaultCommunications);
  const unavailable = value && !choices.some((device) => device.id === value);
  const fallback = mic
    ? "Default communications microphone"
    : "Default communications output";
  return (
    <label>
      <span className="source-name">
        {mic ? <IconMicrophone /> : <IconHeadphones />}
        {name}
      </span>
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => choose(event.currentTarget.value)}
      >
        <option value="">
          {automatic ? "Default · " + automatic.name : fallback}
        </option>
        {unavailable ? (
          <option value={value} disabled>
            Device disconnected
          </option>
        ) : null}
        {choices.map((device) => (
          <option key={device.id} value={device.id}>
            {device.name}
          </option>
        ))}
      </select>
      {unavailable || (!disabled && !choices.length) ? (
        <span className="warn">Source unavailable</span>
      ) : null}
    </label>
  );
}

export function SourcePickers({
  audio,
  locked,
  settings = false,
}: {
  audio: AudioSettings;
  locked: boolean;
  settings?: boolean;
}) {
  const disabled = locked || !audio.loaded;
  return (
    <div className={settings ? "settings-grid" : "source-grid source-pickers"}>
      <Picker
        name={settings ? "Microphone" : "Mic"}
        value={audio.input}
        choose={audio.setInput}
        choices={audio.inputs}
        disabled={disabled}
        mic
      />
      <Picker
        name={settings ? "System output" : "System/Other"}
        value={audio.output}
        choose={audio.setOutput}
        choices={audio.outputs}
        disabled={disabled}
      />
    </div>
  );
}
