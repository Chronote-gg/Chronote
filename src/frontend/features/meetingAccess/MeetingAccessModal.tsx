import { useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Group, Modal, Radio, Stack, Text } from "@mantine/core";
import { uiOverlays } from "../../uiTokens";

import {
  MAX_SELECTED_MEMBERS,
  MeetingAccessMemberPicker,
} from "./MeetingAccessMemberPicker";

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
  serverRules?: {
    attendeeAccessEnabled: boolean | null;
    requiresNotesChannelAccess: boolean;
  };
};

type EditorProps = {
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

function sameAccess(
  original: MeetingAccessState,
  restricted: boolean,
  selected: AccessMember[],
) {
  if (restricted !== original.restricted) return false;
  if (!restricted) return true;
  const selectedIds = new Set(selected.map(({ id }) => id));
  return (
    selectedIds.size === original.members.length &&
    original.members.every(({ id }) => selectedIds.has(id))
  );
}

function describeServerRules(rules: MeetingAccessState["serverRules"]) {
  const channelAccess =
    rules?.requiresNotesChannelAccess === false
      ? "members who can join the original voice channel"
      : "members who can join the original voice channel and read the notes channel";
  const base = `The server owner, administrators, and ${channelAccess} can open this meeting.`;
  if (rules?.attendeeAccessEnabled === true)
    return `${base} Recorded attendees can also open it.`;
  if (rules?.attendeeAccessEnabled === false)
    return `${base} Attending alone does not grant access.`;
  return `${base} The current Attendee access setting could not be verified.`;
}

function MeetingAccessForm({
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
}: EditorProps) {
  const [original] = useState(state);
  const [restricted, setRestricted] = useState(original.restricted);
  const [selected, setSelected] = useState(original.members);
  const unchanged = sameAccess(original, restricted, selected);
  const firstRadio = useRef<HTMLInputElement>(null);
  useEffect(() => firstRadio.current?.focus(), []);
  return (
    <Stack gap="md">
      <Radio.Group
        label="Who can open this meeting in Chronote?"
        value={restricted ? "selected" : "server"}
        onChange={(value) => setRestricted(value === "selected")}
      >
        <Stack gap="sm" mt="xs">
          <Radio
            ref={original.restricted ? undefined : firstRadio}
            data-autofocus={!restricted || undefined}
            value="server"
            label="Use current server rules"
            description={describeServerRules(state.serverRules)}
            disabled={saving}
          />
          <Radio
            ref={original.restricted ? firstRadio : undefined}
            data-autofocus={restricted || undefined}
            value="selected"
            label="Only selected members"
            disabled={saving}
          />
        </Stack>
      </Radio.Group>

      {restricted ? (
        <MeetingAccessMemberPicker
          originalMembers={original.members}
          selected={selected}
          matches={matches}
          search={search}
          searching={searching}
          searchFailed={searchFailed}
          saving={saving}
          onSearch={onSearch}
          onSelectedChange={setSelected}
        />
      ) : null}

      {restricted ? (
        <Text size="sm" c="dimmed">
          Existing share links will stop working. Discord notes already posted,
          exports, and downloaded copies may still be available. A Notion export
          already in progress may finish.
        </Text>
      ) : original.restricted ? (
        <Text size="sm" c="dimmed">
          Restoring server rules won’t repost Discord notes or restore previous
          share links.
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
            unchanged || (restricted && selected.length > MAX_SELECTED_MEMBERS)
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
  );
}

type Props =
  EditorProps | { state?: never; rosterStatus: ReactNode; onClose: () => void };

export function MeetingAccessModal(props: Props) {
  const saving = props.state && props.saving;
  return (
    <Modal
      opened
      onClose={props.onClose}
      closeOnEscape={!saving}
      closeOnClickOutside={!saving}
      withCloseButton={!saving}
      closeButtonProps={{ "aria-label": "Close manage meeting access" }}
      title="Manage meeting access"
      overlayProps={uiOverlays.modal}
      size="lg"
    >
      {props.state ? <MeetingAccessForm {...props} /> : props.rosterStatus}
    </Modal>
  );
}
