import { IconCalendarEvent, IconChevronDown } from "@tabler/icons-react";
import { ALL_MEETINGS } from "../../../types/ask";
import { MeetingSourceIcon } from "../../components/MeetingSources";
import { useGuildContext } from "../../contexts/GuildContext";
import styles from "./AskScopePicker.module.css";

type Props = {
  value: string;
  onChange: (scope: string) => void;
  disabled?: boolean;
};

export function AskScopePicker({ value, onChange, disabled }: Props) {
  const { guilds, loading } = useGuildContext();
  const choices = guilds.filter((guild) => guild.canBrowse !== false);
  const selected = choices.find((guild) => guild.id === value);
  const all = value === ALL_MEETINGS;
  const missingLabel = loading ? "Loading server…" : "Unavailable server";
  return (
    <label className={styles.picker}>
      {selected ? (
        <MeetingSourceIcon compact source={selected} />
      ) : (
        <IconCalendarEvent size={17} aria-hidden />
      )}
      <span className={styles.name}>
        {all ? "All meetings" : (selected?.name ?? missingLabel)}
      </span>
      {(choices.length > 0 || !all) && (
        <>
          <IconChevronDown size={15} aria-hidden />
          <select
            aria-label="Ask scope"
            value={value}
            disabled={disabled}
            onChange={(event) => onChange(event.currentTarget.value)}
          >
            <option value={ALL_MEETINGS}>All meetings</option>
            {!all && !selected && (
              <option value={value} disabled>
                {missingLabel}
              </option>
            )}
            {choices.map((guild) => (
              <option key={guild.id} value={guild.id}>
                {guild.name}
              </option>
            ))}
          </select>
        </>
      )}
    </label>
  );
}
