import { Button, Modal, Pill, Stack, Text } from "@mantine/core";
import styles from "./AskStartingState.module.css";
import {
  AskStartingState,
  contextKey,
  contextSourceLabel,
  type AskStartingStateProps,
  type AskContextMeeting,
} from "./AskStartingState";
import type { useAskMeetingPicker } from "./useAskMeetingPicker";
import type { ListMode } from "../../utils/askLinks";

type Query = ReturnType<typeof useAskMeetingPicker>["startingContextQuery"];
export function AskModeNotice({
  ready,
  agentEnabled,
}: {
  ready: boolean;
  agentEnabled: boolean;
}) {
  if (!ready || agentEnabled) return null;
  return (
    <Text size="xs" c="dimmed" role="note">
      Recent history mode: answers use up to 25 recent accessible meetings. Full
      history search is not enabled yet.
    </Text>
  );
}
export function AskStartingContext({
  visible,
  agentEnabled,
  query,
  pickerProps,
}: {
  visible: boolean;
  agentEnabled: boolean;
  query: Query;
  pickerProps: AskStartingStateProps;
}) {
  if (!visible) return null;
  return (
    <AskStartingState
      {...pickerProps}
      hideScope={!agentEnabled}
      onSearchChange={undefined}
      searchQuery=""
      meetings={query.data?.meetings ?? []}
      coverage={query.data?.coverage.status}
      semanticCoverage={undefined}
      loading={query.isPending}
      failed={query.isError}
      onLoadMore={undefined}
      onRetry={() => {
        void query.refetch();
      }}
    />
  );
}
export function AskContextAction({
  searchEnabled,
  listMode,
  isArchived,
  pending,
  onOpen,
}: {
  searchEnabled: boolean;
  listMode: ListMode;
  isArchived: boolean;
  pending: boolean;
  onOpen: () => void;
}) {
  if (!searchEnabled || listMode !== "mine" || isArchived) return null;
  return (
    <Button
      variant="subtle"
      size="compact-xs"
      disabled={pending}
      onClick={onOpen}
    >
      Add meeting context
    </Button>
  );
}
export function AskContextChips({
  meetings,
  sources,
  listMode,
  isArchived,
  pending,
  onRemove,
}: {
  meetings: AskContextMeeting[];
  sources?: AskStartingStateProps["sources"];
  listMode: ListMode;
  isArchived: boolean;
  pending: boolean;
  onRemove: (id: string) => void;
}) {
  if (!meetings.length || listMode !== "mine" || isArchived) return null;
  return (
    <Stack gap={4}>
      <Text size="xs" c="dimmed">
        Included with your next question as meeting context
      </Text>
      <Pill.Group>
        {meetings.map((meeting) => {
          const source = contextSourceLabel(meeting.serverId, sources);
          const description = source
            ? `${meeting.title} · ${source}`
            : meeting.title;
          return (
            <Pill
              key={contextKey(meeting)}
              title={description}
              withRemoveButton
              removeButtonProps={{
                "aria-hidden": false,
                tabIndex: 0,
                disabled: pending,
                "aria-label": `Remove ${description} from context`,
              }}
              onRemove={() => onRemove(contextKey(meeting))}
              disabled={pending}
            >
              <span className={styles.chip}>
                <span>{meeting.title}</span>
                {source && (
                  <>
                    {" "}
                    · <span>{source}</span>
                  </>
                )}
              </span>
            </Pill>
          );
        })}
      </Pill.Group>
    </Stack>
  );
}
export function AskContextModal({
  opened,
  searchEnabled,
  onClose,
  pickerProps,
}: {
  opened: boolean;
  searchEnabled: boolean;
  onClose: () => void;
  pickerProps: AskStartingStateProps;
}) {
  return (
    <Modal
      opened={opened && searchEnabled}
      onClose={onClose}
      title="Meeting context"
      size="lg"
    >
      <AskStartingState {...pickerProps} />
    </Modal>
  );
}
