import { useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  Loader,
  NativeSelect,
  SimpleGrid,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { IconShieldLock } from "@tabler/icons-react";
import type { ServerAccessPolicy } from "../../../services/serverAccessPolicy";
import { trpc } from "../../services/trpc";
import Surface from "../../components/Surface";
import {
  AccessRolePicker,
  hasMissingRole,
  type ReaderRole,
} from "./AccessRolePicker";

type Props = {
  policy: ServerAccessPolicy;
  roles?: ReaderRole[];
  channelCount?: number;
  busy: boolean;
  onSave: (policy: ServerAccessPolicy) => void;
};
type Audience =
  ServerAccessPolicy["channelAccess"] | ServerAccessPolicy["portal"];
const incomplete = (choice: Audience, roles?: ReaderRole[]) =>
  choice.mode === "roles" &&
  (!choice.roleIds.length || hasMissingRole(choice.roleIds, roles));

function portalChoice(value: string): ServerAccessPolicy["portal"] {
  if (value === "roles") return { mode: "roles", roleIds: [] };
  return { mode: value === "all" ? "all" : "admins" };
}
function channelChoice(value: string): ServerAccessPolicy["channelAccess"] {
  if (value === "roles") return { mode: "roles", roleIds: [] };
  return { mode: value === "all" ? "all" : "off" };
}

function ChannelExceptions({ count }: { count?: number }) {
  if (count === undefined)
    return (
      <Text c="orange" size="sm">
        Voice channel reader roles could not be checked.
      </Text>
    );
  if (count === 0) return null;
  return (
    <Text size="sm">
      {count} voice {count === 1 ? "channel has" : "channels have"} reader
      roles. Those members can open meetings in that channel without either
      permission check if they can browse the portal.
    </Text>
  );
}

type ChoiceProps = Pick<Props, "roles" | "busy"> & {
  draft: ServerAccessPolicy;
  set: Props["onSave"];
};

function PortalChoice({ draft, set, roles, busy }: ChoiceProps) {
  return (
    <Stack gap="sm">
      <NativeSelect
        label="Who can browse the portal?"
        disabled={busy}
        value={draft.portal.mode}
        data={[
          { value: "all", label: "All server members" },
          { value: "roles", label: "Selected roles" },
          { value: "admins", label: "Owner and Administrators only" },
        ]}
        onChange={(e) =>
          set({ ...draft, portal: portalChoice(e.currentTarget.value) })
        }
      />
      {draft.portal.mode === "roles" && (
        <AccessRolePicker
          label="Portal roles"
          roles={roles}
          disabled={busy}
          value={draft.portal.roleIds}
          onChange={(roleIds) =>
            set({ ...draft, portal: { mode: "roles", roleIds } })
          }
        />
      )}
      <Text size="sm" c="dimmed">
        Browsing lets members find meetings they can read. People or roles
        selected on one meeting can still open its direct link.
      </Text>
      <Text size="sm" c="dimmed">
        Manage Server lets members change server and channel access, even if
        they can’t browse.
      </Text>
    </Stack>
  );
}

function ReaderChoice({ draft, set, roles, busy }: ChoiceProps) {
  return (
    <Stack gap="sm">
      <Checkbox
        label="Recorded attendees"
        description="Includes people recorded in the voice channel’s chat. They must also be able to browse."
        disabled={busy}
        checked={draft.attendees}
        onChange={(e) => set({ ...draft, attendees: e.currentTarget.checked })}
      />
      <NativeSelect
        label="Who can qualify through channel permissions?"
        disabled={busy}
        value={draft.channelAccess.mode}
        data={[
          { value: "off", label: "Off" },
          { value: "roles", label: "Selected roles" },
          { value: "all", label: "All portal members" },
        ]}
        onChange={(e) =>
          set({ ...draft, channelAccess: channelChoice(e.currentTarget.value) })
        }
      />
      {draft.channelAccess.mode === "roles" && (
        <AccessRolePicker
          label="Channel permission roles"
          roles={roles}
          disabled={busy}
          value={draft.channelAccess.roleIds}
          onChange={(roleIds) =>
            set({ ...draft, channelAccess: { mode: "roles", roleIds } })
          }
        />
      )}
      {draft.channelAccess.mode !== "off" ? (
        <Text size="sm">
          Even without attending, eligible portal members can read a meeting
          with View Channel and Connect in the original voice channel plus View
          Channel and Read Message History in the notes channel. Both channels
          must still exist.
        </Text>
      ) : (
        <Text size="sm" c="dimmed">
          Channel permissions alone give no access.
        </Text>
      )}
    </Stack>
  );
}

export function ServerAccessForm({
  policy,
  roles,
  channelCount,
  busy,
  onSave,
}: Props) {
  const [draft, set] = useState(policy);
  const changed = JSON.stringify(draft) !== JSON.stringify(policy);
  const invalid =
    incomplete(draft.portal, roles) || incomplete(draft.channelAccess, roles);
  const standard =
    draft.attendees && draft.channelAccess.mode === "off" && channelCount === 0;
  const inputs = { draft, set, roles, busy };
  return (
    <Stack gap="md">
      <Group gap="sm">
        <IconShieldLock size={22} />
        <Title order={3}>Server access</Title>
        <Badge variant="light" color={standard ? "teal" : "blue"}>
          {standard ? "Attendees only" : "Custom"}
        </Badge>
      </Group>
      <Text size="sm">
        Only current members can read server meetings. The server owner and
        Discord Administrators can always open every meeting.
      </Text>
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xl" verticalSpacing="lg">
        <PortalChoice {...inputs} />
        <ReaderChoice {...inputs} />
      </SimpleGrid>
      <ChannelExceptions count={channelCount} />
      <Text size="sm">
        These settings don’t hide posts already in Discord or change who can
        read new posts there. For meetings that follow defaults, later summaries
        and live voice replies can repeat details to people who can’t open the
        earlier meeting.
      </Text>
      {changed && (
        <Alert color="orange" title="Review access before saving">
          Changes affect past and future meetings. Meetings limited to selected
          readers keep their own lists. New members and future role holders can
          qualify under the updated rules.
        </Alert>
      )}
      <Group justify="flex-end">
        {changed && (
          <Button variant="subtle" disabled={busy} onClick={() => set(policy)}>
            Discard changes
          </Button>
        )}
        <Button
          loading={busy}
          disabled={!changed || invalid}
          onClick={() => onSave(draft)}
        >
          Save server access
        </Button>
      </Group>
    </Stack>
  );
}

export function ServerAccessPanel({ serverId }: { serverId: string }) {
  const input = { serverId };
  const utils = trpc.useUtils();
  const query = trpc.serverAccess.get.useQuery(input, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  const roles = trpc.serverAccess.roles.useQuery(input, { retry: false });
  const channels = trpc.serverAccess.channels.useQuery(input, { retry: false });
  const save = trpc.serverAccess.save.useMutation({
    onSuccess: (policy) => {
      utils.serverAccess.get.setData(input, policy);
      void utils.servers.listEligible.invalidate();
      void utils.meetings.invalidate();
      void utils.meetingAccess.invalidate();
    },
  });
  function reload() {
    save.reset();
    void query.refetch();
    void roles.refetch();
    void channels.refetch();
  }
  if (query.isLoading)
    return <Loader aria-label="Loading server access" size="sm" />;
  if (!query.data || query.isError)
    return (
      <Alert title="Couldn’t verify server access" color="orange">
        Settings are unavailable.{" "}
        <Button size="compact-sm" variant="subtle" onClick={reload}>
          Try again
        </Button>
      </Alert>
    );
  return (
    <Surface id="server-access" p="lg" data-testid="server-access">
      <Stack gap="sm">
        <ServerAccessForm
          key={serverId + ":" + query.data.revision}
          policy={query.data}
          roles={roles.isError ? undefined : roles.data}
          channelCount={channels.isError ? undefined : channels.data?.length}
          onSave={(policy) => save.mutate({ ...input, policy })}
          busy={save.isPending}
        />
        {save.isSuccess && (
          <Text role="status" c="teal" size="sm">
            Server access saved.
          </Text>
        )}
        {save.error && (
          <Alert color="orange" title="Server access wasn’t saved">
            {save.error.data?.code === "CONFLICT"
              ? "Another manager changed access. Reload to review their changes."
              : "Check your permissions and selected roles."}{" "}
            <Button size="compact-sm" variant="subtle" onClick={reload}>
              Reload access
            </Button>
          </Alert>
        )}
      </Stack>
    </Surface>
  );
}
