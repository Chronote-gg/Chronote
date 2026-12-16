import { useState } from "react";
import { notifications } from "@mantine/notifications";
import type { MeetingShareVisibility } from "../../../features/meetingShares/MeetingShareModal";
import { trpc } from "../../../services/trpc";
import { buildMeetingShareUrl } from "../../../utils/meetingShareLinks";
import type { MeetingDetailInput } from "../../../utils/meetingLibrary";

const isTrpcErrorWithCode = (
  error: unknown,
): error is { data?: { code?: string } } =>
  Boolean(error && typeof error === "object" && "data" in error);

function meetingShareDisabled(
  ownershipScope: "guild" | "personal" | undefined,
  personalShareManageable: boolean,
  shareQuery: { isLoading: boolean; error: unknown },
) {
  if (ownershipScope === "personal") return !personalShareManageable;
  if (shareQuery.isLoading) return true;
  const error = shareQuery.error;
  return (
    isTrpcErrorWithCode(error) &&
    (error.data?.code === "FORBIDDEN" || error.data?.code === "NOT_FOUND")
  );
}

function drawerShareUrl(serverId: string | null, shareId: string | null) {
  const origin = typeof window !== "undefined" ? window.location.origin : null;
  if (!origin || !serverId || !shareId) return "";
  return buildMeetingShareUrl({ origin, serverId, shareId });
}

export function useMeetingShareDialogs() {
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [accessEditorOpen, setAccessEditorOpen] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [personalShareModalOpen, setPersonalShareModalOpen] = useState(false);
  const [personalShareError, setPersonalShareError] = useState<string | null>(
    null,
  );

  const reset = () => {
    setShareModalOpen(false);
    setShareError(null);
    setPersonalShareModalOpen(false);
    setPersonalShareError(null);
  };

  return {
    shareModalOpen,
    setShareModalOpen,
    accessEditorOpen,
    setAccessEditorOpen,
    shareError,
    setShareError,
    personalShareModalOpen,
    setPersonalShareModalOpen,
    personalShareError,
    setPersonalShareError,
    reset,
  };
}

type ShareTarget = {
  selectedGuildId: string | null;
  selectedMeetingId: string | null;
  detail: MeetingDetailInput | null;
};

function useShareQueries({
  selectedGuildId,
  selectedMeetingId,
  detail,
}: ShareTarget) {
  const input = {
    serverId: selectedGuildId ?? "",
    meetingId: selectedMeetingId ?? "",
  };
  const selected = Boolean(selectedGuildId && selectedMeetingId);
  const shareStateQuery = trpc.meetingShares.getShareState.useQuery(input, {
    enabled: selected && detail?.ownershipScope !== "personal",
  });
  const shareMutation = trpc.meetingShares.setVisibility.useMutation();
  const rotateShareMutation = trpc.meetingShares.rotate.useMutation();
  const personalShareManageable = detail?.personalShareManageable === true;
  const personalShareStateQuery = trpc.meetings.personalShareState.useQuery(
    input,
    {
      enabled: selected && personalShareManageable,
    },
  );
  const personalShareMutation =
    trpc.meetings.setPersonalShareGrants.useMutation();
  const shareDisabled = meetingShareDisabled(
    detail?.ownershipScope,
    personalShareManageable,
    shareStateQuery,
  );
  return {
    shareStateQuery,
    shareMutation,
    rotateShareMutation,
    personalShareManageable,
    personalShareStateQuery,
    personalShareMutation,
    shareDisabled,
  };
}

function guildShareSettings(
  selectedGuildId: string | null,
  shareStateQuery: ReturnType<typeof useShareQueries>["shareStateQuery"],
) {
  const meetingSharingPolicy =
    shareStateQuery.data?.meetingSharingPolicy ?? "server";
  const sharingEnabled = meetingSharingPolicy !== "off";
  const publicSharingEnabled = meetingSharingPolicy === "public";
  const shareVisibility = shareStateQuery.data?.state.visibility ?? "private";
  const shareId = shareStateQuery.data?.state.shareId ?? null;
  const shareDisplayVisibility: MeetingShareVisibility =
    shareVisibility === "public" && !publicSharingEnabled
      ? "server"
      : shareVisibility;
  const shareUrl = drawerShareUrl(selectedGuildId, shareId);
  return {
    sharingEnabled,
    publicSharingEnabled,
    visibility: shareDisplayVisibility,
    shareUrl,
  };
}

export function useMeetingSharing({
  selectedGuildId,
  selectedMeetingId,
  detail,
  dialogs,
  trpcUtils,
  invalidateMeetingLists,
}: ShareTarget & {
  dialogs: ReturnType<typeof useMeetingShareDialogs>;
  trpcUtils: ReturnType<typeof trpc.useUtils>;
  invalidateMeetingLists: () => Promise<void>;
}) {
  const {
    shareModalOpen,
    setShareModalOpen,
    shareError,
    setShareError,
    personalShareModalOpen,
    setPersonalShareModalOpen,
    personalShareError,
    setPersonalShareError,
  } = dialogs;
  const {
    shareStateQuery,
    shareMutation,
    rotateShareMutation,
    personalShareManageable,
    personalShareStateQuery,
    personalShareMutation,
    shareDisabled,
  } = useShareQueries({ selectedGuildId, selectedMeetingId, detail });
  const settings = guildShareSettings(selectedGuildId, shareStateQuery);
  const { shareUrl } = settings;

  const handleOpenShare = () => {
    if (shareDisabled) {
      return;
    }
    if (detail?.ownershipScope === "personal") {
      setPersonalShareModalOpen(true);
      return;
    }
    setShareModalOpen(true);
  };

  const handleCopyShareLink = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      notifications.show({ color: "green", message: "Share link copied." });
    } catch (err) {
      console.error("Failed to copy share link", err);
      notifications.show({
        color: "red",
        message: "Unable to copy the share link right now.",
      });
    }
  };

  const handleSetShareVisibility = async (
    next: MeetingShareVisibility,
    options?: { acknowledgePublic?: boolean },
  ) => {
    if (!selectedGuildId || !selectedMeetingId) return;
    setShareError(null);
    try {
      const result = await shareMutation.mutateAsync({
        serverId: selectedGuildId,
        meetingId: selectedMeetingId,
        visibility: next,
        acknowledgePublic: options?.acknowledgePublic,
      });
      if (result.state.rotated) {
        notifications.show({ message: "Share link rotated." });
      }
      await shareStateQuery.refetch();
    } catch (err) {
      console.error("Failed to update meeting share visibility", err);
      setShareError("Unable to update sharing right now.");
    }
  };

  const handleRotateShare = async () => {
    if (!selectedGuildId || !selectedMeetingId) return;
    setShareError(null);
    try {
      await rotateShareMutation.mutateAsync({
        serverId: selectedGuildId,
        meetingId: selectedMeetingId,
      });
      notifications.show({ message: "Share link rotated." });
      await shareStateQuery.refetch();
    } catch (err) {
      console.error("Failed to rotate meeting share", err);
      setShareError("Unable to rotate the link right now.");
    }
  };

  const handleSetPersonalShareGrants = async (input: {
    userIds: string[];
    guildIds: string[];
  }) => {
    if (!selectedGuildId || !selectedMeetingId) return;
    setPersonalShareError(null);
    try {
      await personalShareMutation.mutateAsync({
        serverId: selectedGuildId,
        meetingId: selectedMeetingId,
        userIds: input.userIds,
        guildIds: input.guildIds,
      });
      notifications.show({ message: "Personal sharing updated." });
      await Promise.all([
        personalShareStateQuery.refetch(),
        trpcUtils.meetings.detail.invalidate(),
        invalidateMeetingLists(),
      ]);
      setPersonalShareModalOpen(false);
    } catch (err) {
      console.error("Failed to update personal meeting sharing", err);
      setPersonalShareError("Unable to update personal sharing right now.");
    }
  };

  return {
    personalShareManageable,
    shareDisabled,
    sharePending:
      shareMutation.isPending ||
      rotateShareMutation.isPending ||
      personalShareMutation.isPending,
    onShare: handleOpenShare,
    personalModalProps: {
      opened: personalShareModalOpen,
      onClose: () => setPersonalShareModalOpen(false),
      accessGrants: personalShareStateQuery.data?.accessGrants ?? [],
      saving: personalShareMutation.isPending,
      error: personalShareError,
      onSave: handleSetPersonalShareGrants,
    },
    guildModalProps: {
      ...settings,
      opened: shareModalOpen,
      onClose: () => setShareModalOpen(false),
      shareError,
      sharePending: shareMutation.isPending,
      rotatePending: rotateShareMutation.isPending,
      onCopyLink: handleCopyShareLink,
      onSetVisibility: handleSetShareVisibility,
      onRotate: handleRotateShare,
    },
  };
}
