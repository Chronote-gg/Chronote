import type { CSSProperties, HTMLAttributes } from "react";
import { MeetingCaptureNotice } from "../../../components/MeetingCaptureNotice";
import {
  formatMeetingCaptureNotice,
  type MeetingCapturePresentation,
} from "../../../../utils/meetingCaptureNotice";
import {
  ActionIcon,
  Divider,
  Group,
  Menu,
  ScrollArea,
  Stack,
  Text,
  Tooltip,
} from "@mantine/core";
import {
  IconCopy,
  IconFileImport,
  IconExternalLink,
  IconPencil,
  IconSparkles,
  IconUpload,
  IconThumbDown,
  IconThumbUp,
} from "@tabler/icons-react";
import MarkdownBody from "../../../components/MarkdownBody";
import Surface from "../../../components/Surface";
import { uiSpacing } from "../../../uiTokens";
import type { MeetingProcessingOutcome } from "../../../../types/meetingProcessing";
import { getMeetingProcessingNotice } from "../../../../utils/meetingProcessing";

type SummaryFeedback = "up" | "down" | null;

type ViewportTestIdProps = HTMLAttributes<HTMLDivElement> & {
  "data-testid": string;
};

const summaryViewportProps: ViewportTestIdProps = {
  "data-testid": "meeting-summary-scroll-viewport",
};

type MeetingSummaryPanelProps = MeetingCapturePresentation & {
  summary: string;
  notes: string;
  summaryFeedback: SummaryFeedback;
  feedbackPending: boolean;
  copyDisabled: boolean;
  scrollable?: boolean;
  onFeedbackUp: () => void;
  onFeedbackDown: () => void;
  onCopySummary: () => void;
  onEditNotes?: () => void;
  onImportNotes?: () => void;
  notionActionLabel?: string;
  notionActionPending?: boolean;
  notionPageUrl?: string;
  onNotionAction?: () => void;
  onOpenNotionPage?: () => void;
  onSuggestCorrection?: () => void;
  style?: CSSProperties;
  processing?: MeetingProcessingOutcome;
};

type ProcessingNoticeProps = Pick<
  MeetingSummaryPanelProps,
  "processing" | "notes"
>;

const ProcessingNotice = ({ processing, notes }: ProcessingNoticeProps) => {
  const notice = getMeetingProcessingNotice(processing, Boolean(notes.trim()));
  if (!notice) return null;
  const colors = { error: "red", warning: "yellow", neutral: "dimmed" };
  return (
    <Text
      role={notice.tone === "neutral" ? "status" : "alert"}
      c={colors[notice.tone]}
    >
      {notice.text}
    </Text>
  );
};

function SummaryNotices(props: MeetingCapturePresentation & { notes: string }) {
  const { recovery, recoveryNotice, processing, notes } = props;
  const recovered =
    recovery?.disposition === "done" && recovery.outcome === "completed";
  const notice = props.captureNotice ?? formatMeetingCaptureNotice(props);
  return (
    <>
      <MeetingCaptureNotice
        {...props}
        captureNotice={notice}
        recoveryNotice={recovered ? undefined : recoveryNotice}
      />
      {!notice && <ProcessingNotice processing={processing} notes={notes} />}
    </>
  );
}

type ActionStateProps = Pick<
  MeetingSummaryPanelProps,
  | "processing"
  | "notes"
  | "copyDisabled"
  | "feedbackPending"
  | "onNotionAction"
  | "notionActionPending"
  | "onOpenNotionPage"
  | "onSuggestCorrection"
>;

const getDisabledActions = (props: ActionStateProps) => {
  const noGeneratedNotes = Boolean(props.processing && !props.notes.trim());
  return {
    copy: props.copyDisabled || noGeneratedNotes,
    feedback: props.feedbackPending || noGeneratedNotes,
    notion:
      !props.onNotionAction || props.notionActionPending || noGeneratedNotes,
    openNotion: !props.onOpenNotionPage || noGeneratedNotes,
    correction: !props.onSuggestCorrection || noGeneratedNotes,
  };
};

export function MeetingSummaryPanel({
  summary,
  notes,
  summaryFeedback,
  feedbackPending,
  copyDisabled,
  scrollable = true,
  onFeedbackUp,
  onFeedbackDown,
  onCopySummary,
  onEditNotes,
  onImportNotes,
  notionActionLabel,
  notionActionPending = false,
  notionPageUrl,
  onNotionAction,
  onOpenNotionPage,
  onSuggestCorrection,
  style,
  processing,
  capture,
  captureCoverage,
  captureNotice,
  recovery,
  recoveryNotice,
}: MeetingSummaryPanelProps) {
  const disabled = getDisabledActions({
    processing,
    notes,
    copyDisabled,
    feedbackPending,
    onNotionAction,
    notionActionPending,
    onOpenNotionPage,
    onSuggestCorrection,
  });
  const panelStyle: CSSProperties = scrollable
    ? {
        display: "flex",
        flexDirection: "column",
        flex: "0 0 auto",
        maxHeight: "max(16rem, 62dvh)",
      }
    : {};
  const summaryBody = (
    <>
      <SummaryNotices
        capture={capture}
        captureCoverage={captureCoverage}
        captureNotice={captureNotice}
        recovery={recovery}
        recoveryNotice={recoveryNotice}
        processing={processing}
        notes={notes}
      />
      {summary && <MarkdownBody content={summary} compact />}
      {summary && notes && <Divider />}
      {notes && <MarkdownBody content={notes} />}
    </>
  );
  const summaryContent = <Stack gap="xs">{summaryBody}</Stack>;

  return (
    <Surface
      p="sm"
      data-testid="meeting-summary"
      style={{
        ...panelStyle,
        ...style,
      }}
    >
      <Group gap="xs" mb={6} justify="space-between" align="center" wrap="wrap">
        <Text component="h2" m={0} fw={650} size="lg">
          Summary
        </Text>
        <Group gap={4} align="center" wrap="nowrap">
          <Tooltip label="Copy summary">
            <ActionIcon
              variant="subtle"
              color="gray"
              onClick={onCopySummary}
              disabled={disabled.copy}
              aria-label="Copy summary as Markdown"
            >
              <IconCopy size={14} />
            </ActionIcon>
          </Tooltip>
          <ActionIcon
            variant={summaryFeedback === "up" ? "light" : "subtle"}
            color={summaryFeedback === "up" ? "teal" : "gray"}
            onClick={onFeedbackUp}
            disabled={disabled.feedback}
            aria-label="Mark summary helpful"
          >
            <IconThumbUp size={14} />
          </ActionIcon>
          <ActionIcon
            variant={summaryFeedback === "down" ? "light" : "subtle"}
            color={summaryFeedback === "down" ? "red" : "gray"}
            onClick={onFeedbackDown}
            disabled={disabled.feedback}
            aria-label="Mark summary needs work"
          >
            <IconThumbDown size={14} />
          </ActionIcon>
          <Menu withinPortal={false} position="bottom-end">
            <Menu.Target>
              <ActionIcon
                variant="subtle"
                color="gray"
                aria-label="Notes actions"
                title="Notes actions"
              >
                <IconPencil size={14} />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item
                leftSection={<IconPencil size={14} />}
                onClick={onEditNotes}
                disabled={!onEditNotes}
              >
                Edit notes
              </Menu.Item>
              <Menu.Item
                leftSection={<IconFileImport size={14} />}
                onClick={onImportNotes}
                disabled={!onImportNotes}
              >
                Import notes
              </Menu.Item>
              {notionActionLabel ? (
                <Menu.Item
                  leftSection={<IconUpload size={14} />}
                  onClick={onNotionAction}
                  disabled={disabled.notion}
                >
                  {notionActionLabel}
                </Menu.Item>
              ) : null}
              {notionPageUrl ? (
                <Menu.Item
                  leftSection={<IconExternalLink size={14} />}
                  onClick={onOpenNotionPage}
                  disabled={disabled.openNotion}
                >
                  Open Notion page
                </Menu.Item>
              ) : null}
              <Menu.Item
                leftSection={<IconSparkles size={14} />}
                onClick={onSuggestCorrection}
                disabled={disabled.correction}
              >
                Suggest correction (AI)
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </Group>
      </Group>
      {scrollable ? (
        <ScrollArea
          style={{ flex: "0 1 auto", minHeight: 0 }}
          offsetScrollbars
          type="auto"
          scrollbarSize={10}
          data-testid="meeting-summary-scroll"
          viewportProps={summaryViewportProps}
          styles={{
            viewport: {
              paddingRight: `var(--mantine-spacing-${uiSpacing.scrollAreaGutter})`,
            },
          }}
        >
          {summaryContent}
        </ScrollArea>
      ) : (
        summaryContent
      )}
    </Surface>
  );
}

export default MeetingSummaryPanel;
