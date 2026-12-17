import { notifications } from "@mantine/notifications";
import type { NotionExportStatus } from "../../../../types/notionIntegration";
import { connectNotion } from "../../../services/connectNotion";
import { trpc } from "../../../services/trpc";

type NotionAction = {
  notionActionLabel?: string;
  onNotionAction?: () => void;
};

function resolveNotionAction({
  configured,
  connected,
  status,
  loading,
  failed,
  canRetry,
  retry,
  exportMeeting,
  sync,
}: {
  configured: boolean;
  connected: boolean;
  status?: NotionExportStatus;
  loading: boolean;
  failed: boolean;
  canRetry: boolean;
  retry: () => void;
  exportMeeting: () => void;
  sync: () => void;
}): NotionAction {
  if (!configured) return { notionActionLabel: "Notion unavailable" };
  if (connected && loading)
    return { notionActionLabel: "Loading Notion status..." };
  if ((connected && failed) || !status) {
    return { notionActionLabel: "Notion status unavailable" };
  }
  if (status.source === "automation") {
    if (status.exported && !status.outdated && !status.lastError) return {};
    return canRetry
      ? { notionActionLabel: "Retry Notion automation", onNotionAction: retry }
      : { notionActionLabel: "Notion automation needs attention" };
  }
  if (!connected)
    return {
      notionActionLabel: "Connect Notion",
      onNotionAction: connectNotion,
    };
  if (!status.exported)
    return {
      notionActionLabel: "Export to Notion",
      onNotionAction: exportMeeting,
    };
  return {
    notionActionLabel: status.outdated
      ? "Sync latest to Notion"
      : "Sync to Notion",
    onNotionAction: sync,
  };
}

export function useMeetingNotionActions({
  selectedGuildId,
  selectedMeetingId,
  canRetry,
  trpcUtils,
}: {
  selectedGuildId: string | null;
  selectedMeetingId: string | null;
  canRetry: boolean;
  trpcUtils: ReturnType<typeof trpc.useUtils>;
}) {
  const notionStatusQuery = trpc.notion.status.useQuery();
  const notionExportStatusQuery = trpc.notion.exportStatus.useQuery(
    {
      serverId: selectedGuildId ?? "",
      meetingId: selectedMeetingId ?? "",
    },
    {
      enabled: Boolean(
        selectedGuildId &&
        selectedMeetingId &&
        notionStatusQuery.data?.configured,
      ),
    },
  );
  const notionExportMutation = trpc.notion.exportMeeting.useMutation();
  const notionSyncMutation = trpc.notion.syncMeeting.useMutation();
  const notionRetryAutomationMutation =
    trpc.notion.retryAutomationExport.useMutation();

  const handleExportToNotion = async () => {
    if (!selectedGuildId || !selectedMeetingId) return;
    try {
      const result = await notionExportMutation.mutateAsync({
        serverId: selectedGuildId,
        meetingId: selectedMeetingId,
      });
      notifications.show({ message: "Meeting notes exported to Notion." });
      await trpcUtils.notion.exportStatus.invalidate();
      if (result.pageUrl) {
        window.open(result.pageUrl, "_blank", "noopener,noreferrer");
      }
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Unable to export to Notion right now.";
      notifications.show({ color: "red", message });
    }
  };

  const handleSyncToNotion = async () => {
    if (!selectedGuildId || !selectedMeetingId) return;
    try {
      await notionSyncMutation.mutateAsync({
        serverId: selectedGuildId,
        meetingId: selectedMeetingId,
      });
      notifications.show({ message: "Notion page synced." });
      await trpcUtils.notion.exportStatus.invalidate();
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Unable to sync Notion right now.";
      notifications.show({ color: "red", message });
    }
  };

  const handleRetryNotionAutomation = async () => {
    if (!selectedGuildId || !selectedMeetingId) return;
    try {
      await notionRetryAutomationMutation.mutateAsync({
        serverId: selectedGuildId,
        meetingId: selectedMeetingId,
      });
      notifications.show({ message: "Notion automation retried." });
      await trpcUtils.notion.exportStatus.invalidate();
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Unable to retry Notion automation right now.";
      notifications.show({ color: "red", message });
    }
  };

  const handleOpenNotionPage = () => {
    const pageUrl = notionExportStatusQuery.data?.pageUrl;
    if (!pageUrl) return;
    window.open(pageUrl, "_blank", "noopener,noreferrer");
  };

  const action = resolveNotionAction({
    configured: notionStatusQuery.data?.configured ?? false,
    connected: notionStatusQuery.data?.connected ?? false,
    status: notionExportStatusQuery.data,
    loading:
      notionExportStatusQuery.isLoading || notionExportStatusQuery.isFetching,
    failed: Boolean(notionExportStatusQuery.error),
    canRetry,
    retry: handleRetryNotionAutomation,
    exportMeeting: handleExportToNotion,
    sync: handleSyncToNotion,
  });
  const notionActionPending =
    notionExportMutation.isPending ||
    notionSyncMutation.isPending ||
    notionRetryAutomationMutation.isPending;
  return {
    ...action,
    notionActionPending,
    notionPageUrl: notionExportStatusQuery.data?.pageUrl,
    onOpenNotionPage: handleOpenNotionPage,
  };
}
