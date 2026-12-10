import { useRef } from "react";
import {
  Avatar,
  Button,
  Group,
  MultiSelect,
  Pill,
  Stack,
  Text,
} from "@mantine/core";
import type { ComboboxRenderPillInput } from "@mantine/core";
import type { AccessMember } from "./MeetingAccessModal";
import classes from "./MeetingAccessMemberPicker.module.css";

export const MAX_SELECTED_MEMBERS = 500;

type Props = {
  originalMembers: AccessMember[];
  selected: AccessMember[];
  matches: AccessMember[];
  search: string;
  searching: boolean;
  searchFailed: boolean;
  saving: boolean;
  onSearch: (query: string) => void;
  onSelectedChange: (members: AccessMember[]) => void;
};

function emptyMatchText(searching: boolean, hasSearch: boolean) {
  if (searching) return "Searching…";
  if (hasSearch) return "No matching members";
  return "Type at least 2 characters to search";
}

function MemberPill({
  member,
  option,
  onRemove,
  disabled,
}: ComboboxRenderPillInput & { member?: AccessMember }) {
  return (
    <Pill
      classNames={{ root: classes.pill, label: classes.label }}
      withRemoveButton={!disabled}
      onRemove={onRemove}
      removeButtonProps={{
        className: classes.remove,
        "aria-hidden": false,
        "aria-label": `Remove ${option.label}`,
      }}
    >
      <Group component="span" gap={4} wrap="nowrap" miw={0}>
        <Avatar src={member?.avatarUrl} alt="" size={16} radius="xl">
          {option.label.slice(0, 1).toUpperCase()}
        </Avatar>
        <Text span size="xs" truncate>
          {option.label}
        </Text>
        {member?.username ? (
          <Text span size="xs" c="dimmed" truncate>
            @{member.username}
          </Text>
        ) : null}
      </Group>
    </Pill>
  );
}
function MemberLabel({ member }: { member: AccessMember }) {
  return (
    <Group gap="xs" wrap="nowrap" miw={0}>
      <Avatar src={member.avatarUrl} alt="" size="sm" radius="xl">
        {member.label.slice(0, 1).toUpperCase()}
      </Avatar>
      <div style={{ minWidth: 0 }}>
        <Text size="sm" truncate>
          {member.label}
        </Text>
        {member.username ? (
          <Text size="xs" c="dimmed" truncate>
            @{member.username}
          </Text>
        ) : null}
      </div>
    </Group>
  );
}

export function MeetingAccessMemberPicker({
  originalMembers,
  selected,
  matches,
  search,
  searching,
  searchFailed,
  saving,
  onSearch,
  onSelectedChange,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const members = new Map(
    [...originalMembers, ...matches, ...selected].map((member) => [
      member.id,
      member,
    ]),
  );
  const hasSearch = search.trim().length >= 2;
  const choices = new Set(
    (hasSearch ? matches : [...originalMembers, ...selected]).map(
      ({ id }) => id,
    ),
  );

  return (
    <Stack gap="xs">
      <MultiSelect
        ref={inputRef}
        label="Members with access"
        description="Search this server by name or Discord username."
        placeholder={selected.length ? undefined : "Search server members"}
        searchable
        maxLength={100}
        maxValues={MAX_SELECTED_MEMBERS}
        disabled={saving}
        searchValue={search}
        onSearchChange={onSearch}
        value={selected.map(({ id }) => id)}
        onChange={(ids) =>
          onSelectedChange(ids.flatMap((id) => members.get(id) ?? []))
        }
        data={[...members.values()].map(({ id, label }) => ({
          value: id,
          label,
        }))}
        filter={({ options }) =>
          options.filter(
            (option) => "value" in option && choices.has(option.value),
          )
        }
        comboboxProps={{ withinPortal: false }}
        nothingFoundMessage={emptyMatchText(searching, hasSearch)}
        renderPill={(props) => (
          <MemberPill
            {...props}
            member={members.get(String(props.option.value))}
          />
        )}
        renderOption={({ option }) => {
          const member = members.get(option.value);
          return member ? <MemberLabel member={member} /> : option.label;
        }}
      />
      {selected.length > 0 ? (
        <Button
          variant="subtle"
          size="compact-sm"
          w="fit-content"
          disabled={saving}
          onClick={() => {
            onSelectedChange([]);
            inputRef.current?.focus();
          }}
        >
          Clear selection
        </Button>
      ) : null}
      {selected.length >= MAX_SELECTED_MEMBERS ? (
        <Text size="sm" c="dimmed">
          {selected.length > MAX_SELECTED_MEMBERS
            ? "More than 500 people are selected. Remove people or clear the selection to choose a smaller group."
            : "You can select up to 500 members."}
        </Text>
      ) : null}
      {searchFailed ? (
        <Text size="sm" c="red" role="status">
          Search is unavailable. Try a different query.
        </Text>
      ) : null}
      {selected.length === 0 ? (
        <Text size="sm" c="dimmed">
          No one will have access to the meeting content in Chronote.
        </Text>
      ) : null}
    </Stack>
  );
}
