import { useState } from "react";
import { Alert, Button, Group, Loader, Stack, Text } from "@mantine/core";
import type { VoiceChannelReaders } from "../../../services/serverAccessPolicy";
import { trpc } from "../../services/trpc";
import Surface from "../../components/Surface";
import {
  AccessRolePicker,
  hasMissingRole,
  type ReaderRole,
} from "./AccessRolePicker";

type VoiceFormProps = {
  readers: VoiceChannelReaders;
  roles?: ReaderRole[];
  saving: boolean;
  onSave: (roles: string[]) => void;
};

export function VoiceChannelReadersForm({
  readers,
  roles,
  saving,
  onSave,
}: VoiceFormProps) {
  const [ids, setIds] = useState(readers.roleIds);
  const changed =
    ids.length !== readers.roleIds.length ||
    ids.some((id) => !readers.roleIds.includes(id));
  const invalid = hasMissingRole(ids, roles);
  return (
    <Stack gap="sm">
      <AccessRolePicker
        label="Voice channel reader roles"
        roles={roles}
        disabled={saving}
        value={ids}
        onChange={setIds}
      />
      <Text size="sm">
        These roles can read meetings held here without attending, joining voice
        or reading the notes channel. They still need portal access.
      </Text>
      {changed && (
        <Alert color="orange" title="Past and future meetings">
          This changes access for meetings that follow server defaults,
          including for future role holders. Meetings limited to selected
          readers stay restricted.
        </Alert>
      )}
      <Text c="dimmed" size="xs">
        Reader roles save separately from recording settings.
      </Text>
      <Group justify="flex-end">
        {ids.length > 0 && (
          <Button
            variant="subtle"
            size="xs"
            disabled={saving}
            onClick={() => setIds([])}
          >
            Clear reader roles
          </Button>
        )}
        <Button
          variant="light"
          size="sm"
          loading={saving}
          disabled={!changed || invalid}
          onClick={() => onSave(ids)}
        >
          Save reader roles
        </Button>
      </Group>
    </Stack>
  );
}

export function VoiceChannelReadersPanel({
  channelId,
  serverId,
}: {
  channelId: string;
  serverId: string;
}) {
  const input = { channelId, serverId };
  const query = trpc.serverAccess.channel.useQuery(input, {
    retry: false,
    refetchOnWindowFocus: false,
  });
  const roles = trpc.serverAccess.roles.useQuery(
    { serverId },
    { retry: false },
  );
  const utils = trpc.useUtils();
  const save = trpc.serverAccess.saveChannel.useMutation({
    onSuccess: (next) => {
      utils.serverAccess.channel.setData(input, next);
      void utils.serverAccess.channels.invalidate({ serverId });
      void utils.meetings.invalidate();
      void utils.ask.invalidate();
      void utils.meetingAccess.invalidate();
    },
  });
  if (query.isLoading)
    return <Loader size="sm" aria-label="Loading voice channel reader roles" />;
  const current = query.isError ? undefined : query.data;
  return (
    <Surface tone="soft" p="md">
      <Stack gap="sm">
        {current && (
          <VoiceChannelReadersForm
            key={current.revision}
            readers={current}
            roles={roles.isError ? undefined : roles.data}
            saving={save.isPending}
            onSave={(roleIds) =>
              save.mutate({ ...input, revision: current.revision, roleIds })
            }
          />
        )}
        {current && save.isSuccess && (
          <Text role="status" size="sm" c="teal">
            Reader roles saved.
          </Text>
        )}
        {(!current || save.isError) && (
          <Alert color="orange" title="Check voice channel access">
            {save.error?.data?.code === "CONFLICT"
              ? "Another manager changed reader roles. Reload before saving."
              : "Couldn’t verify this channel’s reader roles."}
            <Button
              size="compact-sm"
              variant="subtle"
              onClick={() => {
                save.reset();
                void query.refetch();
                void roles.refetch();
              }}
            >
              Reload roles
            </Button>
          </Alert>
        )}
      </Stack>
    </Surface>
  );
}
