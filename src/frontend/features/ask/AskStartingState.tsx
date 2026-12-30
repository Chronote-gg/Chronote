import { useId } from "react";
import {
  Button,
  Group,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from "@mantine/core";
import { PortalLoading } from "../../components/PortalLoading";
import { askMeetingKey, type AskMeetingSelection } from "../../../types/ask";
import { IconCheck, IconPlus } from "@tabler/icons-react";
import styles from "./AskStartingState.module.css";
import { isPersonalMeeting } from "../../../utils/meetingOwnership";

export type AskContextMeeting = {
  serverId?: string;
  id: string;
  title: string;
  timestamp: string;
};

export function contextSelection({
  serverId,
  id,
}: AskContextMeeting): AskMeetingSelection {
  return serverId ? { serverId, id } : id;
}

export const contextKey = (item: AskContextMeeting) =>
  askMeetingKey(contextSelection(item));

export type AskStartingStateProps = {
  sources?: { id: string; name: string }[];
  hideScope?: boolean;
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
  onLoadMore?: () => void;
  coverage?: "ready" | "partial" | "unavailable";
  semanticCoverage?: "ready" | "partial" | "unavailable";
  count?: number;
  notesCount?: number;
  meetings: AskContextMeeting[];
  loading: boolean;
  failed: boolean;
  selectedIds: string[];
  onSelect: (meeting: AskContextMeeting) => void;
  onExample: (question: string) => void;
  onRetry: () => void;
};

function scopeText({
  loading,
  failed,
  count,
  notesCount,
  searchQuery = "",
  coverage,
}: AskStartingStateProps) {
  if (loading) return null;
  if (failed) return "Meeting history could not be loaded.";
  if (count === 0) return "No matching meetings are available to Ask.";
  if (count !== undefined)
    return `${count} accessible meetings in this view${notesCount === undefined ? "" : ` (${notesCount} with notes)`}`;
  if (searchQuery.trim()) return "Matching accessible meetings";
  if (coverage === "ready") return null;
  return "Meeting coverage is not yet confirmed.";
}
function CoverageNotice({ coverage, semanticCoverage }: AskStartingStateProps) {
  if (coverage && coverage !== "ready")
    return (
      <Text size="xs" c="dimmed" role="note">
        {coverage === "partial"
          ? "Search is still catching up. Some accessible meetings may be missing."
          : "Search is unavailable. Complete library coverage is not confirmed."}
      </Text>
    );
  if (coverage === "ready" && semanticCoverage && semanticCoverage !== "ready")
    return (
      <Text size="xs" c="dimmed" role="note">
        Semantic search is still catching up. Keyword results may be available.
      </Text>
    );
  return null;
}
export function contextSourceLabel(
  serverId?: string,
  sources?: AskStartingStateProps["sources"],
) {
  if (!serverId) return null;
  if (isPersonalMeeting({ guildId: serverId })) return "Personal";
  const source = sources?.find((item) => item.id === serverId);
  return source?.name ?? null;
}

function ContextCards({
  meetings,
  sources,
  hideScope,
  onSearchChange,
  loading,
  failed,
  count,
  selectedIds,
  onSelect,
}: AskStartingStateProps) {
  const listId = useId();
  if (loading) return <PortalLoading region="meetings" />;
  if (failed) return null;
  if (!meetings.length) {
    if (!count) return null;
    return (
      <Text size="sm" c="dimmed">
        These meetings do not have notes yet.
      </Text>
    );
  }
  return (
    <>
      {!hideScope ? (
        <Text size="sm" fw={600} mt={8}>
          {onSearchChange ? "Meetings" : "Recent meetings"}
        </Text>
      ) : null}
      {meetings.map((meeting, index) => {
        const key = contextKey(meeting);
        const source = contextSourceLabel(meeting.serverId, sources);
        const added = selectedIds.includes(key);
        const atLimit = selectedIds.length >= 3;
        const label = added
          ? "Added"
          : atLimit
            ? "Remove a meeting to add another"
            : "Add to context";
        const disabled = added || atLimit;
        const description = listId + "-" + index;
        return (
          <UnstyledButton
            key={key}
            className={styles.row}
            aria-label={`${meeting.title}, ${label}`}
            aria-describedby={description}
            title={label}
            aria-disabled={disabled}
            onClick={disabled ? undefined : () => onSelect(meeting)}
          >
            <span className={styles.info}>
              <Text component="span" size="sm" fw={550} lineClamp={2}>
                {meeting.title}
              </Text>
              <Text
                component="span"
                id={description}
                size="xs"
                c="dimmed"
                className={styles.detail}
              >
                {source && (
                  <>
                    <span title={source}>{source}</span> ·{" "}
                  </>
                )}
                <time dateTime={meeting.timestamp}>
                  {new Date(meeting.timestamp).toLocaleDateString()}
                </time>
              </Text>
            </span>
            {added ? (
              <IconCheck size={18} aria-hidden />
            ) : (
              <IconPlus size={18} aria-hidden />
            )}
          </UnstyledButton>
        );
      })}
    </>
  );
}
export function AskStartingState(props: AskStartingStateProps) {
  const {
    hideScope,
    loading,
    failed,
    onRetry,
    onSearchChange,
    searchQuery = "",
    onExample,
    onLoadMore,
  } = props;
  const scope = scopeText(props);
  return (
    <Stack gap={4} w="100%" maw={640} mx="auto">
      {scope && (!hideScope || failed) ? (
        <Text size="sm" role="status">
          {scope}
        </Text>
      ) : null}
      {failed ? (
        <Button variant="subtle" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
      <CoverageNotice {...props} />
      {onSearchChange ? (
        <TextInput
          label="Find meeting context"
          placeholder="Search titles, summaries and notes"
          value={searchQuery}
          onChange={(event) => onSearchChange(event.currentTarget.value)}
        />
      ) : null}
      <Group gap="xs">
        {[
          {
            label: "Decisions",
            question: "What decisions were made in our meetings?",
          },
          {
            label: "Action items",
            question: "What action items were recorded, and who owns them?",
          },
        ].map(({ label, question }) => (
          <Button
            key={question}
            variant="default"
            radius="xl"
            size="xs"
            styles={{ label: { whiteSpace: "normal", textAlign: "left" } }}
            onClick={() => onExample(question)}
          >
            {label}
          </Button>
        ))}
      </Group>
      <ContextCards {...props} />
      {onLoadMore ? (
        <Button variant="subtle" loading={loading} onClick={onLoadMore}>
          More meetings
        </Button>
      ) : null}
    </Stack>
  );
}
