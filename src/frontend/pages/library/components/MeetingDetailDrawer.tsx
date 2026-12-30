import { MeetingUpdateDeliveryRow } from "./MeetingUpdateDeliveryRow";
import shell from "../../../layouts/PortalShell.module.css";
import { useEffect, useRef, useState } from "react";
import { withMeetingCaptureNotice } from "../../../../utils/meetingCaptureNotice";
import { useSearch } from "@tanstack/react-router";
import {
  Box,
  Center,
  Drawer,
  Group,
  Loader,
  Stack,
  Text,
  useComputedColorScheme,
  useMantineTheme,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useMediaQuery } from "@mantine/hooks";
import { IconUsers } from "@tabler/icons-react";
import Surface from "../../../components/Surface";
import { trpc } from "../../../services/trpc";
import { uiOverlays } from "../../../uiTokens";
import {
  endLiveMeeting,
  fetchLiveMeetingStatus,
} from "../../../services/liveMeetingControl";
import { MEETING_STATUS } from "../../../../types/meetingLifecycle";
import type { LiveMeetingMeta } from "../../../../types/liveMeeting";
import { MeetingDetailStreamNotice } from "./MeetingDetailStreamNotice";
import type { MeetingEventType } from "../../../../types/meetingTimeline";
import { useMeetingPlayback } from "../hooks/useMeetingPlayback";
import { useMeetingDetail } from "../hooks/useMeetingDetail";
import { useMeetingUpdateFeedback } from "../hooks/useMeetingUpdateFeedback";
import { useMeetingNotesSaves } from "../hooks/useMeetingNotesSaves";
import {
  useMeetingShareDialogs,
  useMeetingSharing,
} from "../hooks/useMeetingSharing";
import { useMeetingNotionActions } from "../hooks/useMeetingNotionActions";
import {
  useMeetingNotesCorrection,
  useNotesCorrectionDraft,
} from "../hooks/useMeetingNotesCorrection";
import {
  processingPanelProps,
  resolveDetailErrorMessage,
  resolveRenameDraft,
  type MeetingDetailInput,
  type MeetingDetails,
} from "../../../utils/meetingLibrary";
import MeetingDetailHeader from "./MeetingDetailHeader";
import MeetingDetailModals from "./MeetingDetailModals";
import MeetingDeleteModal from "./MeetingDeleteModal";
import MeetingAudioPanel from "./MeetingAudioPanel";
import { MeetingSummaryPanel } from "./MeetingSummaryPanel";
import MeetingNotesEditorModal from "./MeetingNotesEditorModal";
import MeetingNotesImportModal from "./MeetingNotesImportModal";
import { downloadMeetingExport } from "./meetingExport";
import { MeetingShareModal } from "../../../features/meetingShares/MeetingShareModal";
import PersonalMeetingShareModal from "../../../features/meetingShares/PersonalMeetingShareModal";
import { MeetingDrawerAccess } from "./MeetingDrawerAccess";
import { MeetingDrawerTitle } from "./MeetingDrawerTitle";
import { meetingUpdateSaveCopy } from "./MeetingUpdateDeliveryStatus";
import DictionaryTeachingModal from "../../../features/settings/DictionaryTeachingModal";
import { MeetingDetailContent } from "./MeetingDetailContent";

type MeetingDetailDrawerProps = {
  opened: boolean;
  selectedMeetingId: string | null;
  selectedGuildId: string | null;
  canManageSelectedGuild: boolean;
  channelNameMap: Map<string, string>;
  invalidateMeetingLists: () => Promise<void>;
  onFullScreenChange?: (fullScreen: boolean) => void;
  onClose: () => void;
};

function liveCaptureProps(
  meeting: MeetingDetails,
  streamMeeting?: LiveMeetingMeta | null,
) {
  if (streamMeeting?.meetingId !== meeting.meetingId || !streamMeeting.capture)
    return {};
  return {
    capture: streamMeeting.capture,
    captureNotice: streamMeeting.captureNotice ?? meeting.captureNotice,
    captureCoverage: streamMeeting.captureCoverage ?? meeting.captureCoverage,
    recoveryNotice: streamMeeting.recoveryNotice ?? meeting.recoveryNotice,
  };
}

function summaryText(
  meeting: MeetingDetails,
  detail: MeetingDetailInput | null,
  displayStatus: ReturnType<typeof useMeetingDetail>["displayStatus"],
) {
  const notes = detail?.notes ?? "";
  const summary = detail?.summarySentence?.trim() ?? "";
  if (!notes.trim() && !summary && displayStatus !== "unavailable") {
    return { summary: "", notes: meeting.notes };
  }
  // The list preview can be an excerpt from the notes themselves.
  return {
    summary: notes.trimStart().startsWith(summary) ? "" : summary,
    notes,
  };
}

function summaryClipboard(detail: MeetingDetailInput | null) {
  const summaryCopyText = detail
    ? withMeetingCaptureNotice(detail.notes ?? "", detail)
    : "";
  const canCopySummary = Boolean(detail?.notes?.trim());

  const handleCopySummary = async () => {
    if (!canCopySummary) return;
    try {
      await navigator.clipboard.writeText(summaryCopyText);
      notifications.show({
        color: "green",
        message: "Summary copied to clipboard.",
      });
    } catch (err) {
      notifications.show({
        color: "red",
        message: "Unable to copy the summary. Please try again.",
      });
      console.error("Failed to copy summary", err);
    }
  };

  return { copyDisabled: !canCopySummary, onCopySummary: handleCopySummary };
}

function useDrawerLayout(fullScreen: boolean) {
  const theme = useMantineTheme();
  const mobile = !useMediaQuery(`(min-width: ${theme.breakpoints.sm})`, true);
  const compact = !mobile && !fullScreen;
  return {
    mobile,
    compact,
    size: compact ? "xl" : "100%",
    offset: mobile ? 0 : 8,
    stackStyle: mobile ? undefined : { flex: 1, minHeight: 0 },
  };
}

export default function MeetingDetailDrawer({
  opened,
  selectedMeetingId,
  selectedGuildId,
  canManageSelectedGuild,
  channelNameMap,
  invalidateMeetingLists,
  onFullScreenChange,
  onClose,
}: MeetingDetailDrawerProps) {
  const theme = useMantineTheme();
  const scheme = useComputedColorScheme("dark");
  const isDark = scheme === "dark";
  const search = useSearch({ strict: false });
  const fullScreenFromSearch = search.fullScreen === true;
  const trpcUtils = trpc.useUtils();

  const [activeFilters, setActiveFilters] = useState<MeetingEventType[]>([]);

  const [fullScreen, setFullScreen] = useState(false);
  const layout = useDrawerLayout(fullScreen);
  const [endMeetingModalOpen, setEndMeetingModalOpen] = useState(false);
  const [endMeetingLoading, setEndMeetingLoading] = useState(false);
  const [endMeetingPreflightLoading, setEndMeetingPreflightLoading] =
    useState(false);
  const [archiveModalOpen, setArchiveModalOpen] = useState(false);
  const [archiveNextState, setArchiveNextState] = useState<boolean | null>(
    null,
  );
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [renameModalOpen, setRenameModalOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [summaryFeedback, setSummaryFeedback] = useState<"up" | "down" | null>(
    null,
  );
  const [feedbackModalOpen, setFeedbackModalOpen] = useState(false);
  const [feedbackDraft, setFeedbackDraft] = useState("");
  const [notesEditorModalOpen, setNotesEditorModalOpen] = useState(false);
  const [notesImportModalOpen, setNotesImportModalOpen] = useState(false);

  const correctionDraft = useNotesCorrectionDraft();
  const initializedMeetingIdRef = useRef<string | null>(null);

  const dialogs = useMeetingShareDialogs();
  const { accessEditorOpen, setAccessEditorOpen } = dialogs;

  const deliveryFeedback = useMeetingUpdateFeedback({
    opened,
    selectedGuildId,
    selectedMeetingId,
    invalidateMeetingLists,
  });
  const {
    selectionKey,
    acknowledgeSave,
    isCurrentSelection,
    refreshSavedMeeting,
    resetDeliveryFeedback,
  } = deliveryFeedback;
  const {
    detail,
    meeting,
    detailLoading,
    detailError,
    liveStreamEnabled,
    liveStream,
    displayStatus,
    displayAttendees,
    displayEvents,
    timelineEmptyLabel,
  } = useMeetingDetail({
    opened,
    acknowledgedDelivery: deliveryFeedback.acknowledgedDelivery,
    selectedGuildId,
    selectedMeetingId,
    channelNameMap,
    invalidateMeetingLists,
  });

  const archiveMutation = trpc.meetings.setArchived.useMutation();
  const deleteMutation = trpc.meetings.delete.useMutation();
  const renameMutation = trpc.meetings.rename.useMutation();
  const feedbackMutation = trpc.feedback.submitSummary.useMutation();
  const correctionModalProps = useMeetingNotesCorrection({
    selectedGuildId,
    selectedMeetingId,
    canManageSelectedGuild,
    draft: correctionDraft,
    feedback: deliveryFeedback,
  });
  const {
    updateNotesMutation,
    importNotesMutation,
    handleNotesEditorSave,
    handleNotesImport,
  } = useMeetingNotesSaves({
    selectedGuildId,
    selectedMeetingId,
    detail,
    feedback: deliveryFeedback,
    onEditorSaved: () => setNotesEditorModalOpen(false),
    onImported: () => setNotesImportModalOpen(false),
  });

  const sharing = useMeetingSharing({
    selectedGuildId,
    selectedMeetingId,
    detail,
    dialogs,
    trpcUtils,
    invalidateMeetingLists,
  });
  const canManageMeetingMetadata =
    canManageSelectedGuild || sharing.personalShareManageable;
  const notion = useMeetingNotionActions({
    selectedGuildId,
    selectedMeetingId,
    canRetry: canManageMeetingMetadata,
    trpcUtils,
  });
  const clipboard = summaryClipboard(detail);

  useEffect(() => {
    if (!opened) initializedMeetingIdRef.current = null;
    if (!meeting) return;
    if (initializedMeetingIdRef.current === meeting.id) return;
    initializedMeetingIdRef.current = meeting.id;
    resetDeliveryFeedback();
    setRenameDraft(resolveRenameDraft(meeting));
    setRenameError(null);
    setSummaryFeedback(meeting.summaryFeedback ?? null);
    setFeedbackDraft("");
    setFeedbackModalOpen(false);

    dialogs.reset();
    setNotesEditorModalOpen(false);
    correctionDraft.resetForMeeting();
  }, [meeting, opened]);

  useEffect(() => {
    if (!selectedMeetingId) {
      setFullScreen(false);
      return;
    }
    setFullScreen(fullScreenFromSearch);
  }, [selectedMeetingId, fullScreenFromSearch]);

  const resetDrawerState = () => {
    resetDeliveryFeedback();
    setFullScreen(false);
    setEndMeetingModalOpen(false);
    setArchiveModalOpen(false);
    setArchiveNextState(null);
    setDeleteModalOpen(false);
    setRenameModalOpen(false);
    setFeedbackModalOpen(false);
    setFeedbackDraft("");
    setNotesEditorModalOpen(false);
    setNotesImportModalOpen(false);
    correctionDraft.resetForClose();
    dialogs.reset();
  };

  const handleCloseDrawer = () => {
    resetDrawerState();
    onClose();
  };

  const handleToggleFullScreen = () => {
    const next = !fullScreen;
    setFullScreen(next);
    onFullScreenChange?.(next);
  };

  const preflightEndMeeting = async () => {
    if (!selectedGuildId || !meeting?.meetingId) return;
    try {
      setEndMeetingPreflightLoading(true);
      const status = await fetchLiveMeetingStatus(
        selectedGuildId,
        meeting.meetingId,
      );
      if (status.status !== MEETING_STATUS.IN_PROGRESS) {
        notifications.show({
          color: "gray",
          message: "Meeting is no longer live.",
        });
        return;
      }
      setEndMeetingModalOpen(true);
    } catch {
      notifications.show({
        color: "red",
        message: "Unable to refresh meeting status.",
      });
    } finally {
      setEndMeetingPreflightLoading(false);
    }
  };

  const handleConfirmEndMeeting = async () => {
    if (!selectedGuildId || !meeting?.meetingId) return;
    try {
      setEndMeetingLoading(true);
      await endLiveMeeting(selectedGuildId, meeting.meetingId);
      notifications.show({
        color: "green",
        message: "Ending meeting. Notes will arrive shortly.",
      });
      setEndMeetingModalOpen(false);
      if (liveStreamEnabled) {
        liveStream.retry();
      }
    } catch {
      notifications.show({
        color: "red",
        message: "Unable to end meeting. Please try again.",
      });
    } finally {
      setEndMeetingLoading(false);
    }
  };

  const handleArchiveToggle = async (archived: boolean): Promise<boolean> => {
    if (!selectedGuildId || !meeting) return false;
    try {
      await archiveMutation.mutateAsync({
        serverId: selectedGuildId,
        meetingId: meeting.id,
        archived,
      });
      notifications.show({
        color: "green",
        message: archived
          ? "Meeting archived. You can find it in the Archived view."
          : "Meeting unarchived.",
      });
      await Promise.all([
        invalidateMeetingLists(),
        trpcUtils.meetings.detail.invalidate(),
      ]);
      handleCloseDrawer();
      return true;
    } catch {
      notifications.show({
        color: "red",
        message: "Unable to update archive state. Please try again.",
      });
      return false;
    }
  };

  const handleArchiveConfirm = async () => {
    if (archiveNextState === null) return;
    const ok = await handleArchiveToggle(archiveNextState);
    if (!ok) return;
    setArchiveModalOpen(false);
    setArchiveNextState(null);
  };

  const handleDeleteConfirm = async () => {
    if (!selectedGuildId || !meeting) return;
    try {
      await deleteMutation.mutateAsync({
        serverId: selectedGuildId,
        meetingId: meeting.id,
      });
    } catch (error) {
      notifications.show({
        color: "red",
        message:
          error instanceof Error && error.message
            ? error.message
            : "Unable to delete the meeting. Please try again.",
      });
      return;
    }
    notifications.show({ color: "green", message: "Meeting deleted." });
    handleCloseDrawer();
    await invalidateMeetingLists();
  };

  const handleRenameSave = async () => {
    if (!selectedGuildId || !meeting) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenameError("Meeting name cannot be empty.");
      return;
    }
    setRenameError(null);
    const savedSelectionKey = selectionKey;
    try {
      const result = await renameMutation.mutateAsync({
        serverId: selectedGuildId,
        meetingId: meeting.id,
        meetingName: trimmed,
      });
      if (!acknowledgeSave(result.delivery, savedSelectionKey)) return;
      notifications.show({
        color: "green",
        message: meetingUpdateSaveCopy(result.delivery),
      });
      setRenameModalOpen(false);
      setRenameDraft(result.meetingName);
      await refreshSavedMeeting();
    } catch {
      if (!isCurrentSelection(savedSelectionKey)) return;
      setRenameError(
        renameMutation.error?.message ?? "Unable to rename meeting.",
      );
    }
  };

  const submitSummaryFeedback = async (
    rating: "up" | "down",
    comment?: string,
  ) => {
    if (!selectedGuildId || !meeting) return;
    try {
      await feedbackMutation.mutateAsync({
        serverId: selectedGuildId,
        meetingId: meeting.id,
        rating,
        comment: comment?.trim() || undefined,
      });
      setSummaryFeedback(rating);
      await trpcUtils.meetings.detail.invalidate();
      notifications.show({
        color: "green",
        message: "Thanks for the feedback.",
      });
    } catch {
      notifications.show({
        color: "red",
        message: "Unable to submit feedback right now.",
      });
    }
  };

  const handleSummaryFeedbackUp = () => {
    if (feedbackMutation.isPending) return;
    void submitSummaryFeedback("up");
  };

  const handleSummaryFeedbackDown = () => {
    if (feedbackMutation.isPending) return;
    setFeedbackModalOpen(true);
  };

  const handleSummaryFeedbackSubmit = () => {
    void submitSummaryFeedback("down", feedbackDraft);
    setFeedbackModalOpen(false);
    setFeedbackDraft("");
  };

  const handleDownload = () => {
    if (!detail || !meeting) return;
    downloadMeetingExport(detail, meeting);
  };

  const playback = useMeetingPlayback(
    displayEvents,
    { ...layout, liveStreamEnabled, activeFilters },
    selectedMeetingId,
    meeting,
  );

  function renderMeetingContent() {
    const manageAccess = (
      <MeetingDrawerAccess
        drawerOpened={opened}
        serverId={selectedGuildId}
        meetingId={selectedMeetingId}
        canManageGuild={
          canManageSelectedGuild && detail?.canManageMeetingAccess === true
        }
        ownershipScope={detail?.ownershipScope}
        status={meeting?.status ?? displayStatus}
        opened={accessEditorOpen}
        onOpenedChange={setAccessEditorOpen}
        invalidateMeetingLists={invalidateMeetingLists}
      />
    );

    if (detailError) {
      return (
        <Stack align="center" py="xl">
          <Text c="dimmed">{resolveDetailErrorMessage(detailError)}</Text>
          {manageAccess}
        </Stack>
      );
    }
    if (detailLoading) {
      return (
        <Center py="xl">
          <Loader color="brand" />
        </Center>
      );
    }
    if (!meeting) return null;

    const audioSection = (
      <MeetingAudioPanel
        key={meeting.id}
        audioUrl={meeting.audioUrl}
        {...playback.audioPanelProps}
        accessEnabled={meeting.audioAccessEnabled}
      />
    );

    const summarySection = (
      <MeetingSummaryPanel
        {...summaryText(meeting, detail, displayStatus)}
        {...processingPanelProps(meeting)}
        {...liveCaptureProps(
          meeting,
          liveStreamEnabled ? liveStream.meeting : undefined,
        )}
        summaryFeedback={summaryFeedback}
        feedbackPending={feedbackMutation.isPending}
        {...clipboard}
        scrollable={layout.compact}
        onFeedbackUp={handleSummaryFeedbackUp}
        onFeedbackDown={handleSummaryFeedbackDown}
        onEditNotes={() => setNotesEditorModalOpen(true)}
        onImportNotes={() => setNotesImportModalOpen(true)}
        {...notion}
        onSuggestCorrection={correctionDraft.openNotesCorrectionModal}
      />
    );

    const attendeesSection = (
      <Surface p="sm">
        <Group gap={6} mb={4}>
          <IconUsers size={16} />
          <Text fw={600}>Attendees</Text>
        </Group>
        <Text size="sm" c="dimmed">
          {displayAttendees.join(", ")}
        </Text>
      </Surface>
    );

    return (
      <>
        <MeetingUpdateDeliveryRow
          meeting={meeting}
          feedback={deliveryFeedback}
        />
        <Stack gap="xs" style={layout.stackStyle}>
          {liveStreamEnabled ? (
            <MeetingDetailStreamNotice
              status={liveStream.status}
              onRecheck={liveStream.retry}
            />
          ) : null}
          <MeetingDetailHeader
            meeting={meeting}
            displayStatus={displayStatus}
            canManageSelectedGuild={canManageSelectedGuild}
            canManageMeetingMetadata={canManageMeetingMetadata}
            endMeetingPreflightLoading={endMeetingPreflightLoading}
            archivePending={archiveMutation.isPending}
            deletePending={deleteMutation.isPending}
            deleteRefusal={meeting.deleteRefusal ?? null}
            sharePending={sharing.sharePending}
            shareDisabled={sharing.shareDisabled}
            manageAccess={manageAccess}
            fullScreen={fullScreen}
            mobile={layout.mobile}
            onEndMeeting={preflightEndMeeting}
            onDownload={handleDownload}
            onShare={sharing.onShare}
            onArchiveToggle={() => {
              setArchiveNextState(!meeting.archivedAt);
              setArchiveModalOpen(true);
            }}
            onDelete={() => setDeleteModalOpen(true)}
            onToggleFullScreen={handleToggleFullScreen}
          />

          <MeetingShareModal
            {...sharing.guildModalProps}
            meetingTitle={meeting.title}
          />

          <MeetingDetailContent
            mobile={layout.mobile}
            fullScreen={fullScreen}
            transcriptAccessEnabled={meeting.transcriptAccessEnabled}
            liveStreamEnabled={liveStreamEnabled}
            liveStream={liveStream}
            meetingId={meeting.meetingId}
            transcript={{
              events: displayEvents,
              ...playback.timelineProps,
              activeFilters,
              onFiltersChange: setActiveFilters,
              emptyLabel: timelineEmptyLabel,
            }}
            audioSection={audioSection}
            summarySection={summarySection}
            attendeesSection={attendeesSection}
            onOpenFullScreen={handleToggleFullScreen}
          />
        </Stack>
      </>
    );
  }

  return (
    <Drawer
      opened={opened}
      onClose={handleCloseDrawer}
      closeOnEscape={!accessEditorOpen}
      position="right"
      size={layout.size}
      offset={layout.offset}
      overlayProps={uiOverlays.modal}
      title={
        <MeetingDrawerTitle
          title={meeting?.title}
          archivedAt={meeting?.archivedAt}
          canRename={canManageSelectedGuild}
          status={displayStatus}
          connecting={liveStreamEnabled && liveStream.status === "connecting"}
          onRename={() => setRenameModalOpen(true)}
        />
      }
      data-testid="meeting-drawer"
      classNames={{ content: shell.workspace }}
      padding="sm"
      styles={{
        content: {
          backgroundColor: isDark ? "#0c1020" : theme.white,
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
        },
        header: {
          backgroundColor: isDark ? "#0c1020" : theme.white,
          minHeight: 46,
          paddingBlock: 8,
        },
        body: {
          flex: 1,
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
          overflow: "hidden",
        },
      }}
    >
      {selectedMeetingId ? (
        <Box
          data-testid="meeting-drawer-content"
          style={{
            position: "relative",
            display: "flex",
            flexDirection: "column",
            flex: 1,
            minHeight: 0,
            overflowX: "hidden",
            overflowY: layout.mobile ? "auto" : "hidden",
          }}
        >
          <MeetingDetailModals
            {...correctionModalProps}
            feedbackModalOpen={feedbackModalOpen}
            feedbackDraft={feedbackDraft}
            onFeedbackDraftChange={setFeedbackDraft}
            onFeedbackModalClose={() => setFeedbackModalOpen(false)}
            onFeedbackSubmit={handleSummaryFeedbackSubmit}
            feedbackSubmitting={feedbackMutation.isPending}
            endMeetingModalOpen={endMeetingModalOpen}
            onEndMeetingModalClose={() => setEndMeetingModalOpen(false)}
            onConfirmEndMeeting={handleConfirmEndMeeting}
            endMeetingLoading={endMeetingLoading}
            archiveModalOpen={archiveModalOpen}
            archiveNextState={archiveNextState}
            onArchiveModalClose={() => {
              setArchiveModalOpen(false);
              setArchiveNextState(null);
            }}
            onArchiveConfirm={handleArchiveConfirm}
            archivePending={archiveMutation.isPending}
            renameModalOpen={renameModalOpen}
            renameDraft={renameDraft}
            renameError={renameError}
            onRenameDraftChange={setRenameDraft}
            onRenameModalClose={() => setRenameModalOpen(false)}
            onRenameSave={handleRenameSave}
            renamePending={renameMutation.isPending}
          />
          <MeetingDeleteModal
            opened={deleteModalOpen}
            pending={deleteMutation.isPending}
            onClose={() => setDeleteModalOpen(false)}
            onConfirm={handleDeleteConfirm}
          />
          {selectedGuildId ? (
            <DictionaryTeachingModal
              {...correctionDraft.teachingModalProps}
              serverId={selectedGuildId}
              onSaved={() =>
                trpcUtils.dictionary.list.invalidate({
                  serverId: selectedGuildId,
                })
              }
            />
          ) : null}
          <MeetingNotesEditorModal
            opened={notesEditorModalOpen}
            initialMarkdown={detail?.notes ?? ""}
            initialDelta={detail?.notesDelta}
            saving={updateNotesMutation.isPending}
            onClose={() => setNotesEditorModalOpen(false)}
            onSave={handleNotesEditorSave}
          />
          <MeetingNotesImportModal
            opened={notesImportModalOpen}
            saving={importNotesMutation.isPending}
            onClose={() => setNotesImportModalOpen(false)}
            onImport={handleNotesImport}
          />
          <PersonalMeetingShareModal
            {...sharing.personalModalProps}
            meetingTitle={meeting?.title}
          />
          {renderMeetingContent()}
        </Box>
      ) : null}
    </Drawer>
  );
}
