import { useState } from "react";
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
  const [original] = useState(state);
  const [restricted, setRestricted] = useState(original.restricted);
  const [selected, setSelected] = useState(original.members);
  const unchanged = sameAccess(original, restricted, selected);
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
