import { useRef, useState } from "react";
import {
  Alert,
  Avatar,
  Button,
  Group,
  Modal,
  MultiSelect,
  Pill,
  Radio,
  Stack,
  Text,
} from "@mantine/core";
import { uiOverlays } from "../../uiTokens";

const MAX_SELECTED_MEMBERS = 500;

export type AccessMember = {
  id: string;
  label: string;
  username?: string;
  avatarUrl?: string;
};

export type MeetingAccessState = {
  restricted: boolean;
  version: number;
  members: AccessMember[];
  manageable: boolean;
};

type Props = {
  state: MeetingAccessState;
  matches: AccessMember[];
  search: string;
  searching: boolean;
  searchFailed: boolean;
  saving: boolean;
  saveError?: string;
  onSearch: (query: string) => void;
  onSave: (version: number, restrictedUserIds: string[] | null) => void;
  onClose: () => void;
};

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

export function MeetingAccessModal({
  state,
  matches,
  search,
  searching,
  searchFailed,
  saving,
  saveError,
  onSearch,
  onSave,
  onClose,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [original] = useState(state);
  const [restricted, setRestricted] = useState(original.restricted);
  const [selected, setSelected] = useState(original.members);
  const members = new Map(
    [...original.members, ...matches, ...selected].map((member) => [
      member.id,
      member,
    ]),
  );
  const unchanged =
    restricted === original.restricted &&
    (!restricted ||
      (selected.length === original.members.length &&
        original.members.every((member) =>
          selected.some(({ id }) => id === member.id),
        )));
  const hasSearch = search.trim().length >= 2;
  const choices = new Set(
    (hasSearch ? matches : [...original.members, ...selected]).map(
      ({ id }) => id,
    ),
  );

  return (
    <Modal
      opened
      onClose={onClose}
      closeOnEscape={!saving}
      closeOnClickOutside={!saving}
      withCloseButton={!saving}
      closeButtonProps={{ "aria-label": "Close manage meeting access" }}
      title="Manage meeting access"
      overlayProps={uiOverlays.modal}
      size="lg"
    >
      <Stack gap="md">
        <Radio.Group
          label="Who can open this meeting in Chronote?"
          value={restricted ? "selected" : "server"}
          onChange={(value) => setRestricted(value === "selected")}
        >
          <Stack gap="sm" mt="xs">
            <Radio
              data-autofocus={!restricted || undefined}
              value="server"
              label="Use current server rules"
              disabled={saving}
            />
            <Radio
              data-autofocus={restricted || undefined}
              value="selected"
              label="Only selected members"
              disabled={saving}
            />
          </Stack>
        </Radio.Group>

        {restricted ? (
          <Stack gap="xs">
            <MultiSelect
              ref={inputRef}
              label="Members with access"
              description="Search this server by name or Discord username."
              placeholder={
                selected.length ? undefined : "Search server members"
              }
              searchable
              maxLength={100}
              maxValues={MAX_SELECTED_MEMBERS}
              disabled={saving}
              searchValue={search}
              onSearchChange={onSearch}
              value={selected.map(({ id }) => id)}
              onChange={(ids) =>
                setSelected(ids.flatMap((id) => members.get(id) ?? []))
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
              nothingFoundMessage={
                searching
                  ? "Searching…"
                  : hasSearch
                    ? "No matching members"
                    : "Type at least 2 characters to search"
              }
              renderPill={({ value, option, onRemove, disabled }) => {
                const member = value ? members.get(value) : undefined;
                return (
                  <Pill
                    withRemoveButton={!disabled}
                    onRemove={onRemove}
                    removeButtonProps={{
                      "aria-hidden": false,
                      "aria-label": `Remove ${option.label}`,
                    }}
                  >
                    <Group component="span" gap={4} wrap="nowrap" miw={0}>
                      <Avatar
                        src={member?.avatarUrl}
                        alt=""
                        size={16}
                        radius="xl"
                      >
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
              }}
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
                  setSelected([]);
                  inputRef.current?.focus();
                }}
              >
                Clear selection
              </Button>
            ) : null}
            {selected.length >= MAX_SELECTED_MEMBERS ? (
              <Text size="sm" c="dimmed">
                You can select up to 500 members.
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
        ) : null}

        {restricted ? (
          <Text size="sm" c="dimmed">
            Existing share links will stop working. Discord notes already
            posted, exports, and downloaded copies may still be available. A
            Notion export already in progress may finish.
          </Text>
        ) : original.restricted ? (
          <Text size="sm" c="dimmed">
            Restoring server rules won’t repost Discord notes or restore
            previous share links.
          </Text>
        ) : null}

        {saveError ? (
          <Alert color="red" role="alert">
            {saveError}
          </Alert>
        ) : null}

        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            loading={saving}
            disabled={
              unchanged ||
              (restricted && selected.length > MAX_SELECTED_MEMBERS)
            }
            onClick={() =>
              onSave(
                original.version,
                restricted ? selected.map(({ id }) => id) : null,
              )
            }
          >
            Save access
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
