import { useState } from "react";
import {
  Alert,
  Button,
  Group,
  List,
  Loader,
  Select,
  SimpleGrid,
  Stack,
  Text,
} from "@mantine/core";
import type { MeetingReaders } from "../../../utils/meetingVisibility";
import type {
  previewMeetingAccess,
  ServerReadReason,
} from "../../../services/meetingAccessService";
import { trpc } from "../../services/trpc";
import type { AccessMember } from "./MeetingAccessModal";
import { useAccessMemberSearch } from "./useAccessMemberSearch";

type Decision = Awaited<ReturnType<typeof previewMeetingAccess>>;
const reasons: Record<ServerReadReason, string> = {
  guild_owner: "Owns this server",
  guild_administrator: "Has Discord Administrator",
  meeting_allowlist: "Selected individually",
  meeting_role: "Has a role selected on this meeting",
  voice_channel_role: "Has a reader role for the voice channel",
  attendee: "On the recorded roster",
  channel_permissions: "Meets the role and channel permission rules",
};

export function PreviewDecision({
  label,
  decision,
}: {
  label: string;
  decision: Decision;
}) {
  return (
    <Stack gap={4}>
      <Text fw={600} size="sm">
        {label}
      </Text>
      {decision.reasons.length > 0 ? (
        <>
          <Text c="teal" size="sm">
            {decision.scope === "meeting" ? "Direct link only" : "Can open"}
          </Text>
          <List size="sm">
            {decision.reasons.map((key) => (
              <List.Item key={key}>{reasons[key]}</List.Item>
            ))}
          </List>
        </>
      ) : decision.verified ? (
        <Text size="sm">No access</Text>
      ) : null}
      {!decision.verified && (
        <Text size="sm" c="orange">
          Couldn’t verify all access rules. Try again.
        </Text>
      )}
    </Stack>
  );
}

type PreviewProps = {
  input: { serverId: string; meetingId: string };
  readers: MeetingReaders;
  members: AccessMember[];
};

function previewOptions(
  members: AccessMember[],
  picker: ReturnType<typeof useAccessMemberSearch>,
  selected: AccessMember | null,
) {
  const options = new Map(
    [...members, ...picker.matches, ...(selected ? [selected] : [])].map(
      (member) => [member.id, member],
    ),
  );
  const ids =
    picker.search.trim().length >= 2
      ? [...picker.matches.map((member) => member.id)]
      : [...options.keys()];
  if (selected && !ids.includes(selected.id)) ids.push(selected.id);
  return { ids, options };
}

function PreviewContent({ input, readers, members }: PreviewProps) {
  const [selected, setSelected] = useState<AccessMember | null>(null);
  const picker = useAccessMemberSearch(input, true);
  const { ids, options } = previewOptions(members, picker, selected);
  const result = trpc.meetingAccess.preview.useQuery(
    { ...input, userId: selected?.id ?? "", readers },
    {
      enabled: !!selected,
      retry: false,
      staleTime: 0,
      gcTime: 0,
      refetchOnWindowFocus: "always",
    },
  );
  const data =
    result.isSuccess && result.isFetchedAfterMount && !result.isFetching
      ? result.data
      : undefined;
  return (
    <Stack gap="sm">
      <Select
        label="Check one member"
        placeholder="Choose a participant or search the server"
        searchable
        clearable
        data={ids.map((value) => {
          const row = options.get(value)!;
          return {
            value,
            label: row.username
              ? row.label + " (@" + row.username + ")"
              : row.label,
          };
        })}
        comboboxProps={{ withinPortal: false }}
        value={selected?.id ?? null}
        searchValue={picker.search}
        onSearchChange={picker.onSearch}
        onChange={(id) => setSelected(id ? (options.get(id) ?? null) : null)}
        nothingFoundMessage={
          picker.searching ? "Searching…" : "No matching members"
        }
      />
      {picker.searchFailed && (
        <Text size="sm" c="orange">
          Member search unavailable. Try again.
        </Text>
      )}
      {result.isFetching && <Loader size="sm" aria-label="Checking access" />}
      {result.isError && (
        <Alert color="orange">
          Couldn’t verify access.{" "}
          <Button
            size="compact-sm"
            variant="subtle"
            onClick={() => void result.refetch()}
          >
            Retry
          </Button>
        </Alert>
      )}
      {selected && data && (
        <SimpleGrid cols={{ base: 1, sm: 2 }} aria-live="polite">
          <PreviewDecision label="Now" decision={data.saved} />
          <PreviewDecision label="After saving" decision={data.draft} />
        </SimpleGrid>
      )}
    </Stack>
  );
}

export function MeetingAccessPreview(props: PreviewProps) {
  const [open, setOpen] = useState(false);
  return (
    <Stack gap="xs">
      <Group>
        <Button
          variant="light"
          size="compact-sm"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide preview" : "Preview a member’s access"}
        </Button>
      </Group>
      {open && <PreviewContent {...props} />}
    </Stack>
  );
}
