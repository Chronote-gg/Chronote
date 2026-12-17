import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Alert,
  Anchor,
  Button,
  CopyButton,
  Group,
  List,
  Modal,
  Radio,
  Stack,
  Text,
} from "@mantine/core";
import { uiOverlays } from "../../uiTokens";
import { buildPortalMeetingUrl } from "../../../utils/portalLinks";
import type {
  ServerAccessPolicy,
  VoiceChannelReaders,
} from "../../../services/serverAccessPolicy";
import type { MeetingReaders } from "../../../utils/meetingVisibility";
import {
  MAX_SELECTED_MEMBERS,
  MeetingAccessMemberPicker,
} from "./MeetingAccessMemberPicker";
import {
  AccessRolePicker,
  hasMissingRole,
  roleNames,
  type ReaderRole,
} from "./AccessRolePicker";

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
  recorded: AccessMember[];
  readers: MeetingReaders;
  manageable: boolean;
  serverRules?: {
    policy: ServerAccessPolicy | null;
    channel: VoiceChannelReaders | null;
    requiresNotesChannelAccess: boolean;
  };
};

type EditorProps = {
  input: { serverId: string; meetingId: string };
  state: MeetingAccessState;
  roles?: ReaderRole[];
  matches: AccessMember[];
  search: string;
  searching: boolean;
  searchFailed: boolean;
  saving: boolean;
  saveError?: string;
  onSearch: (query: string) => void;
  onSave: (version: number, readers: MeetingReaders) => void;
  onClose: () => void;
  renderPreview?: (
    readers: MeetingReaders,
    members: AccessMember[],
  ) => ReactNode;
};

function sameIds(saved: string[], draft: string[]) {
  const ids = new Set(draft);
  return saved.length === ids.size && saved.every((id) => ids.has(id));
}

function InheritedRules({
  rules,
  roles,
}: {
  rules: MeetingAccessState["serverRules"];
  roles?: ReaderRole[];
}) {
  if (!rules?.policy)
    return (
      <Text size="sm" c="orange">
        Couldn’t verify current server rules.
      </Text>
    );
  const { policy, channel } = rules;
  const { portal, channelAccess } = policy;
  if (portal.mode === "admins")
    return (
      <Text size="sm">
        Only the owner and Administrators can browse. Other current members need
        a selection on this meeting.
      </Text>
    );
  return (
    <Stack gap={4}>
      <Text size="sm" fw={500}>
        {portal.mode === "roles"
          ? roleNames(portal.roleIds, roles)
          : "All current members"}{" "}
        can browse. These rules grant access to this meeting.
      </Text>
      <List size="sm" spacing={2}>
        {policy.attendees ? (
          <List.Item>
            Recorded attendees, including meeting chat participants.
          </List.Item>
        ) : null}
        {channel?.roleIds.length ? (
          <List.Item>
            Voice channel readers ({roleNames(channel.roleIds, roles)}) while
            the original channel exists. No channel permissions needed.
          </List.Item>
        ) : null}
        {channelAccess.mode !== "off" ? (
          <List.Item>
            {channelAccess.mode === "roles"
              ? roleNames(channelAccess.roleIds, roles)
              : "Portal members"}{" "}
            with View Channel and Connect in voice plus View Channel and Read
            Message History in the notes channel. Both channels must exist.
          </List.Item>
        ) : null}
      </List>
      {!policy.attendees && (
        <Text c="dimmed" size="sm">
          Attending alone gives no access.
        </Text>
      )}
      {!channel && (
        <Text size="sm" c="orange">
          Voice channel readers could not be verified.
        </Text>
      )}
      {channelAccess.mode !== "off" && !rules.requiresNotesChannelAccess ? (
        <Text size="sm" c="orange">
          This meeting has no saved notes channel. Channel permissions can’t
          grant access.
        </Text>
      ) : null}
    </Stack>
  );
}

function AccessLinks({ input }: { input: EditorProps["input"] }) {
  const link = buildPortalMeetingUrl({
    baseUrl: window.location.origin,
    guildId: input.serverId,
    meetingId: input.meetingId,
  });
  return (
    <Group justify="space-between" gap="xs">
      <Anchor
        href={
          "/portal/server/" +
          encodeURIComponent(input.serverId) +
          "/settings#server-access"
        }
        target="_blank"
        rel="noopener noreferrer"
        size="sm"
      >
        Change server defaults
      </Anchor>
      <CopyButton value={link}>
        {({ copied, copy }) => (
          <Button size="compact-sm" variant="subtle" onClick={copy}>
            {copied ? "Link copied" : "Copy meeting link"}
          </Button>
        )}
      </CopyButton>
    </Group>
  );
}

function AudienceNotice({
  selected,
  wasSelected,
  empty,
}: {
  selected: boolean;
  wasSelected: boolean;
  empty: boolean;
}) {
  return (
    <Stack gap={4}>
      {selected && empty ? (
        <Text size="sm" fw={600}>
          Only the owner and Administrators will have access.
        </Text>
      ) : null}
      {!empty ? (
        <Text size="sm">
          <strong>Direct link only</strong> for selected people and role holders
          outside the portal audience. They must be current server members. No
          channel permissions are needed.
        </Text>
      ) : null}
      {!selected && wasSelected && (
        <Text size="sm">
          Restoring server rules keeps the people and roles shown above. It
          won’t repost Discord notes or restore previous share links.
        </Text>
      )}
      <Text size="sm">
        {selected
          ? "Limiting readers keeps these notes out of later summaries and live voice replies. Existing copies can remain."
          : "Later summaries and live voice replies can repeat details from this meeting to a different audience."}
      </Text>
      <Text size="sm" c="dimmed">
        Saving changes invalidates existing share links. Discord notes already
        posted, exports and downloads may still be available. A Notion export
        already in progress may finish.
      </Text>
    </Stack>
  );
}

function MeetingAccessForm({
  state,
  input,
  matches,
  search,
  searching,
  searchFailed,
  saving,
  saveError,
  onSearch,
  onSave,
  onClose,
  roles,
  renderPreview,
}: EditorProps) {
  const [original] = useState(state);
  const [mode, setMode] = useState(original.readers.mode);
  const [people, setPeople] = useState(original.members);
  const [roleIds, setRoleIds] = useState(original.readers.roleIds);
  const firstRadio = useRef<HTMLInputElement>(null);
  useEffect(() => firstRadio.current?.focus(), []);
  const readers = { mode, userIds: people.map((m) => m.id), roleIds };
  const selected = mode === "selected";
  const same =
    mode === original.readers.mode &&
    sameIds(original.readers.userIds, readers.userIds) &&
    sameIds(original.readers.roleIds, roleIds);
  const invalid =
    people.length > MAX_SELECTED_MEMBERS || hasMissingRole(roleIds, roles);
  const options = [...original.recorded, ...original.members];
  return (
    <Stack gap="md">
      <Text size="sm">
        The server owner and Discord Administrators can always open this
        meeting, even when you choose specific people or roles.
      </Text>
      <Radio.Group
        label="Who can open this meeting in Chronote?"
        value={mode}
        onChange={(next) =>
          setMode(next === "selected" ? "selected" : "inherit")
        }
      >
        <Stack gap="sm" mt="xs">
          <Radio
            ref={original.restricted ? undefined : firstRadio}
            value="inherit"
            label="Add readers"
            description="Keep server and voice channel defaults."
            disabled={saving}
          />
          <Radio
            ref={original.restricted ? firstRadio : undefined}
            value="selected"
            label="Limit to selected people and roles"
            description="Replace attendance, voice channel roles and channel permissions."
            disabled={saving}
          />
        </Stack>
      </Radio.Group>
      {!selected && <InheritedRules rules={state.serverRules} roles={roles} />}
      <MeetingAccessMemberPicker
        originalMembers={options}
        selected={people}
        matches={matches}
        search={search}
        searching={searching}
        searchFailed={searchFailed}
        saving={saving}
        onSearch={onSearch}
        onSelectedChange={setPeople}
      />
      <AccessRolePicker
        label="Selected roles"
        roles={roles}
        value={roleIds}
        disabled={saving}
        onChange={setRoleIds}
      />
      <Text size="xs" c="dimmed">
        Selected here · {people.length}{" "}
        {people.length === 1 ? "person" : "people"} · {roleIds.length}{" "}
        {roleIds.length === 1 ? "role" : "roles"}
      </Text>
      <AudienceNotice
        selected={selected}
        wasSelected={original.restricted}
        empty={people.length + roleIds.length === 0}
      />
      {renderPreview?.(readers, [...options, ...people])}
      <AccessLinks input={input} />
      {saveError && (
        <Alert color="red" role="alert">
          {saveError}
        </Alert>
      )}
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button
          loading={saving}
          disabled={same || invalid}
          onClick={() => onSave(original.version, readers)}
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
