import {
  Button,
  Checkbox,
  Group,
  Select,
  Flex,
  Text,
  Title,
} from "@mantine/core";
import { useFocusReturn } from "@mantine/hooks";
import type { MeetingBrowseScope } from "../../types/meetingBrowse";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  MeetingSourceIcon,
  type MeetingSourcesProps,
} from "../components/MeetingSources";
import { useGuildContext } from "../contexts/GuildContext";
import { useMeetingBrowseContext } from "../contexts/MeetingBrowseContext";
import { useInvalidateMeetingLists } from "../hooks/useInvalidateMeetingLists";
import {
  hasBrowseFilters,
  meetingBrowseSearchSchema,
  selectMeetingSource,
  type MeetingBrowseSearch,
} from "../utils/meetingBrowseSearch";
import { meetingBrowseScope } from "./hooks/useMeetingBrowse";
import { LibraryNotionStatus } from "./library/components/LibraryNotionStatus";
import MeetingDetailDrawer from "./library/components/MeetingDetailDrawer";
import { UnifiedMeetingControls } from "./UnifiedMeetingControls";
import { UnifiedMeetingResults } from "./UnifiedMeetingResults";
import classes from "./UnifiedMeetingsPage.module.css";

function MeetingSourcePicker({
  sources,
  scope,
  onSelect,
}: MeetingSourcesProps) {
  const sourcesByValue = new Map(
    sources.map((source) => [`guild:${source.id}`, source]),
  );
  const sourceValue =
    scope.kind === "guild" ? `guild:${scope.serverId}` : scope.kind;
  const selectedSource = sourcesByValue.get(sourceValue);
  return (
    <Select
      hiddenFrom="sm"
      aria-label="Meeting source"
      searchable
      allowDeselect={false}
      comboboxProps={{ withinPortal: false }}
      value={sourceValue}
      leftSection={
        selectedSource ? (
          <MeetingSourceIcon source={selectedSource} compact />
        ) : undefined
      }
      leftSectionWidth={selectedSource ? "var(--bl-control-md)" : undefined}
      rightSectionWidth="var(--bl-target-touch)"
      leftSectionPointerEvents="none"
      renderOption={({ option }) => {
        const source = sourcesByValue.get(option.value);
        return source ? (
          <Group gap="xs" wrap="nowrap">
            <MeetingSourceIcon source={source} compact />
            <Text span size="sm" style={{ overflowWrap: "anywhere" }}>
              {option.label}
            </Text>
          </Group>
        ) : (
          option.label
        );
      }}
      data={[
        { value: "all", label: "All meetings" },
        { value: "personal", label: "Personal recordings" },
        ...sources.map((source) => ({
          value: `guild:${source.id}`,
          label: source.retainedAccess
            ? `${source.name} (previous server)`
            : source.name,
        })),
        ...(!selectedSource && scope.kind === "guild"
          ? [
              {
                value: sourceValue,
                label: "Unavailable server",
              },
            ]
          : []),
      ]}
      onChange={(value) => {
        if (!value) return;
        const next: MeetingBrowseScope =
          value === "all" || value === "personal"
            ? { kind: value }
            : {
                kind: "guild",
                serverId: value.slice("guild:".length),
              };
        onSelect(next);
      }}
    />
  );
}

export default function UnifiedMeetingsPage() {
  const search = meetingBrowseSearchSchema.parse(
    useSearch({ from: "/portal/meetings" }),
  );
  useFocusReturn({ opened: Boolean(search.meetingId) });
  const browse = useMeetingBrowseContext();
  const { guilds } = useGuildContext();
  const navigate = useNavigate({ from: "/portal/meetings" });
  const scope = meetingBrowseScope(search);
  const update = (patch: Partial<MeetingBrowseSearch>) =>
    navigate({
      search: meetingBrowseSearchSchema.parse({ ...search, ...patch }),
    });
  const guild = guilds.find(
    (item) => scope.kind === "guild" && item.id === scope.serverId,
  );
  const sourceAvailable =
    scope.kind !== "guild" ||
    browse.sources.some((source) => source.id === scope.serverId);
  const drawerGuild = guilds.find((item) => item.id === search.meetingServerId);
  const invalidateMeetingLists = useInvalidateMeetingLists(
    search.meetingServerId ?? null,
  );
  const channelNameMap = new Map(
    browse.rows.map((row) => [row.channelId, row.channelName]),
  );
  const openUpload = () => navigate({ to: "/portal/upload" });
  return (
    <Flex
      direction="column"
      gap={{ base: "sm", sm: "lg" }}
      className={classes.meetings}
      data-testid="unified-meetings-page"
    >
      <Group justify="space-between" gap="xs">
        <Title order={2}>Meetings</Title>
        <Button onClick={openUpload}>Upload media</Button>
      </Group>
      <MeetingSourcePicker
        sources={browse.sources}
        scope={scope}
        onSelect={(next) =>
          void navigate({ search: selectMeetingSource(search, next) })
        }
      />
      {!sourceAvailable ? (
        <Text c="dimmed">
          This source is unavailable. Choose another source to browse accessible
          recordings.
        </Text>
      ) : null}
      {sourceAvailable && guild?.canManage ? (
        <LibraryNotionStatus serverId={guild.id} />
      ) : null}
      <Checkbox
        label="Only meetings I attended"
        checked={search.attended}
        onChange={(event) => update({ attended: event.currentTarget.checked })}
      />
      <UnifiedMeetingControls
        search={search}
        update={update}
        rows={browse.rows}
      />
      <Group justify="space-between" gap={4}>
        <Text size="sm" c="dimmed">
          {!browse.error && !browse.isLoading
            ? `${browse.items.length} loaded meetings`
            : ""}
          {browse.hasMore ? ", more available" : ""}
        </Text>
        <Group gap={4}>
          {hasBrowseFilters(search) ? (
            <Button
              size="compact-sm"
              variant="subtle"
              onClick={() =>
                navigate({
                  search: meetingBrowseSearchSchema.parse({
                    scope: search.scope,
                    serverId: search.serverId,
                  }),
                })
              }
            >
              Clear filters
            </Button>
          ) : null}
          <Button
            size="compact-sm"
            variant="subtle"
            onClick={() => void browse.refresh()}
          >
            Refresh
          </Button>
        </Group>
      </Group>
      <UnifiedMeetingResults
        search={search}
        browse={browse}
        guild={guild}
        sourceAvailable={sourceAvailable}
        update={update}
        openUpload={openUpload}
      />
      {browse.hasMore ? (
        <Button loading={browse.isFetching} onClick={browse.loadMore}>
          Load more
        </Button>
      ) : null}
      {search.meetingId && search.meetingServerId ? (
        <MeetingDetailDrawer
          key={`${search.meetingServerId}/${search.meetingId}`}
          opened
          selectedMeetingId={search.meetingId}
          selectedGuildId={search.meetingServerId}
          canManageSelectedGuild={drawerGuild?.canManage === true}
          channelNameMap={channelNameMap}
          invalidateMeetingLists={invalidateMeetingLists}
          onFullScreenChange={(fullScreen) =>
            update({ fullScreen: fullScreen || undefined })
          }
          onClose={() =>
            update({
              meetingId: undefined,
              meetingServerId: undefined,
              eventId: undefined,
              fullScreen: undefined,
            })
          }
        />
      ) : null}
    </Flex>
  );
}
