import { useState } from "react";
import { Button, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconSparkles } from "@tabler/icons-react";
import type { MeetingUpdatePublicDelivery } from "../../../../services/meetingUpdateStatus";
import { trpc } from "../../../services/trpc";
import { meetingUpdateSaveCopy } from "../components/MeetingUpdateDeliveryStatus";
import type { useMeetingUpdateFeedback } from "./useMeetingUpdateFeedback";

export function useNotesCorrectionDraft() {
  const [notesCorrectionModalOpen, setNotesCorrectionModalOpen] =
    useState(false);
  const [notesCorrectionDraft, setNotesCorrectionDraft] = useState("");
  const [notesCorrectionDiff, setNotesCorrectionDiff] = useState<string | null>(
    null,
  );

  const [notesCorrectionToken, setNotesCorrectionToken] = useState<
    string | null
  >(null);
  const [notesCorrectionChanged, setNotesCorrectionChanged] = useState<
    boolean | null
  >(null);
  const [dictionaryTeachingModalOpen, setDictionaryTeachingModalOpen] =
    useState(false);
  const [dictionaryTeachingInstruction, setDictionaryTeachingInstruction] =
    useState("");
  const [dictionaryTeachingContextToken, setDictionaryTeachingContextToken] =
    useState<string | undefined>();

  const handleNotesCorrectionDraftChange = (value: string) => {
    setNotesCorrectionDraft(value);
    setNotesCorrectionDiff(null);
    setNotesCorrectionToken(null);
    setNotesCorrectionChanged(null);
  };

  const openNotesCorrectionModal = () => {
    setNotesCorrectionModalOpen(true);
    handleNotesCorrectionDraftChange("");
  };

  const closeNotesCorrectionModal = () => {
    setNotesCorrectionModalOpen(false);
    handleNotesCorrectionDraftChange("");
  };

  const closeTeaching = () => {
    setDictionaryTeachingModalOpen(false);
    setDictionaryTeachingInstruction("");
    setDictionaryTeachingContextToken(undefined);
  };

  const dismissTeachingOffer = () => {
    notifications.hide("notes-correction-teaching-offer");
    closeTeaching();
  };

  const resetForMeeting = () => {
    handleNotesCorrectionDraftChange("");
    setNotesCorrectionModalOpen(false);
    dismissTeachingOffer();
  };

  const resetForClose = () => {
    closeNotesCorrectionModal();
    dismissTeachingOffer();
  };

  const showProposal = (proposal: {
    diff: string;
    token: string;
    changed: boolean;
  }) => {
    setNotesCorrectionDiff(proposal.diff);
    setNotesCorrectionToken(proposal.token);
    setNotesCorrectionChanged(proposal.changed);
  };

  const offerTeaching = ({
    contextToken,
    contextExpiresAtMs,
    instruction,
    delivery,
  }: {
    contextToken: string;
    contextExpiresAtMs: number;
    instruction: string;
    delivery: MeetingUpdatePublicDelivery;
  }) => {
    setDictionaryTeachingContextToken(contextToken);
    setDictionaryTeachingInstruction(instruction);
    notifications.show({
      id: "notes-correction-teaching-offer",
      title: meetingUpdateSaveCopy(delivery),
      autoClose: Math.max(1, contextExpiresAtMs - Date.now()),
      message: (
        <Stack gap="xs">
          <Text size="sm">
            Want Chronote to recognize this correction in future meetings?
          </Text>
          <Button
            size="compact-sm"
            variant="light"
            leftSection={<IconSparkles size={14} />}
            onClick={() => {
              notifications.hide("notes-correction-teaching-offer");
              if (Date.now() >= contextExpiresAtMs) {
                setDictionaryTeachingContextToken(undefined);
              }
              setDictionaryTeachingModalOpen(true);
            }}
          >
            Teach Chronote from this correction
          </Button>
        </Stack>
      ),
    });
  };

  return {
    openNotesCorrectionModal,
    closeNotesCorrectionModal,
    resetForMeeting,
    resetForClose,
    notesCorrectionToken,
    showProposal,
    offerTeaching,
    modalProps: {
      notesCorrectionModalOpen,
      notesCorrectionDraft,
      notesCorrectionDiff,
      notesCorrectionChanged,
      onNotesCorrectionDraftChange: handleNotesCorrectionDraftChange,
      onNotesCorrectionModalClose: closeNotesCorrectionModal,
    },
    teachingModalProps: {
      opened: dictionaryTeachingModalOpen,
      initialInstruction: dictionaryTeachingInstruction,
      correctionContextToken: dictionaryTeachingContextToken,
      onClose: closeTeaching,
    },
  };
}

export function useMeetingNotesCorrection({
  selectedGuildId,
  selectedMeetingId,
  canManageSelectedGuild,
  draft,
  feedback,
}: {
  selectedGuildId: string | null;
  selectedMeetingId: string | null;
  canManageSelectedGuild: boolean;
  draft: ReturnType<typeof useNotesCorrectionDraft>;
  feedback: ReturnType<typeof useMeetingUpdateFeedback>;
}) {
  const suggestNotesCorrectionMutation =
    trpc.meetings.suggestNotesCorrection.useMutation();
  const applyNotesCorrectionMutation =
    trpc.meetings.applyNotesCorrection.useMutation();
  const {
    selectionKey,
    acknowledgeSave,
    isCurrentSelection,
    refreshSavedMeeting,
  } = feedback;
  const { closeNotesCorrectionModal, notesCorrectionToken } = draft;
  const { notesCorrectionDraft } = draft.modalProps;

  const handleNotesCorrectionGenerate = async () => {
    if (!selectedGuildId || !selectedMeetingId) return;
    const trimmed = notesCorrectionDraft.trim();
    if (!trimmed) {
      notifications.show({
        color: "red",
        message: "Add a suggestion before generating a proposal.",
      });
      return;
    }

    try {
      const result = await suggestNotesCorrectionMutation.mutateAsync({
        serverId: selectedGuildId,
        meetingId: selectedMeetingId,
        suggestion: trimmed,
      });
      draft.showProposal(result);
      if (!result.changed) {
        notifications.show({
          message:
            "No changes suggested. Try adding more detail to your correction.",
        });
      }
    } catch (error) {
      console.error("Failed to suggest notes correction", error);
      notifications.show({
        color: "red",
        message: "Unable to generate a proposal right now.",
      });
    }
  };

  const handleNotesCorrectionApply = async () => {
    if (!selectedGuildId || !selectedMeetingId || !notesCorrectionToken) return;
    const savedSelectionKey = selectionKey;
    try {
      const result = await applyNotesCorrectionMutation.mutateAsync({
        serverId: selectedGuildId,
        meetingId: selectedMeetingId,
        token: notesCorrectionToken,
      });
      if (!acknowledgeSave(result.delivery, savedSelectionKey)) return;
      closeNotesCorrectionModal();
      const contextExpiresAtMs = result.dictionaryTeachingContextExpiresAtMs;
      if (
        canManageSelectedGuild &&
        result.dictionaryTeachingContextToken &&
        contextExpiresAtMs &&
        result.dictionaryTeachingInstruction
      ) {
        draft.offerTeaching({
          contextToken: result.dictionaryTeachingContextToken,
          contextExpiresAtMs,
          instruction: result.dictionaryTeachingInstruction,
          delivery: result.delivery,
        });
      } else {
        notifications.show({ message: meetingUpdateSaveCopy(result.delivery) });
      }
      await refreshSavedMeeting();
    } catch (error) {
      if (!isCurrentSelection(savedSelectionKey)) return;
      console.error("Failed applying notes correction", error);
      notifications.show({
        color: "red",
        message: "Unable to apply this correction right now.",
      });
    }
  };

  return {
    ...draft.modalProps,
    onNotesCorrectionGenerate: handleNotesCorrectionGenerate,
    onNotesCorrectionApply: handleNotesCorrectionApply,
    notesCorrectionGenerating: suggestNotesCorrectionMutation.isPending,
    notesCorrectionApplying: applyNotesCorrectionMutation.isPending,
  };
}
