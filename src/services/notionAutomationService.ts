import { isRestrictedGuildMeeting } from "../utils/meetingVisibility";
import { randomUUID } from "node:crypto";
import { runRuntimeApiOperation } from "./runtimeApiOperationService";
import {
  runNotionMutation,
  assertNotionOutcomeKnown,
} from "./notionOperationLifetime";
import { getNotionIntegrationRepository } from "../repositories/notionIntegrationRepository";
import type { MeetingHistory } from "../types/db";
import { MEETING_STATUS, type MeetingStatus } from "../types/meetingLifecycle";
import type {
  NotionAutomationConfig,
  NotionAutomationMeetingExport,
} from "../types/notionIntegration";
import {
  buildPersonalMeetingGuildId,
  isPersonalMeeting,
  resolveMeetingOwnerUserId,
} from "../utils/meetingOwnership";
import { config as appConfig } from "./configService";
import {
  exportMeetingToNotionAutomation,
  NotionApiError,
  syncMeetingToNotionAutomation,
} from "./notionService";

type AutomationMeetingExportKey = {
  guildId: string;
  meetingId: string;
};

type RunAutoExportParams = {
  meeting: MeetingHistory;
  force?: boolean;
  signal?: AbortSignal;
  /** Called from the finish pipeline's follow-ons, past its terminal save. */
  finishing?: boolean;
};

const hasNotes = (meeting: MeetingHistory) =>
  Boolean(meeting.notes && meeting.notes.trim().length > 0);

// An old-runtime export that never acknowledged may already have created a page.
const hasPendingRecoveryExport = (meeting: MeetingHistory) =>
  Boolean(
    meeting.recoveryExport &&
    !["acknowledged", "skipped"].includes(meeting.recoveryExport.state),
  );

const hasUnfinishedRecovery = (meeting: MeetingHistory) =>
  Boolean(meeting.recovery && meeting.recovery.disposition !== "done") ||
  hasPendingRecoveryExport(meeting);

const FINISHED_STATUSES: readonly MeetingStatus[] = [
  MEETING_STATUS.COMPLETE,
  MEETING_STATUS.INTERRUPTED,
];

/**
 * Under a finish claim the pipeline has saved or adopted the final notes, so a
 * recovery value the old runtime left is stale rather than unfinished.
 */
const isCompletedMeeting = (meeting: MeetingHistory, finishing: boolean) =>
  finishing
    ? !hasPendingRecoveryExport(meeting) &&
      FINISHED_STATUSES.includes(meeting.status ?? MEETING_STATUS.COMPLETE)
    : !hasUnfinishedRecovery(meeting) &&
      ((meeting.status ?? MEETING_STATUS.COMPLETE) ===
        MEETING_STATUS.COMPLETE ||
        (meeting.status === MEETING_STATUS.INTERRUPTED &&
          meeting.recovery?.disposition === "done" &&
          meeting.recovery.outcome === "completed"));

const matchesChannelFilter = (
  config: NotionAutomationConfig,
  meeting: MeetingHistory,
) => {
  const channelIds = config.channelIds ?? [];
  return channelIds.length === 0 || channelIds.includes(meeting.channelId);
};

const matchesTagFilter = (
  config: NotionAutomationConfig,
  meeting: MeetingHistory,
) => {
  const tags = config.tags ?? [];
  if (tags.length === 0) return true;
  const meetingTags = new Set(meeting.tags ?? []);
  return tags.some((tag) => meetingTags.has(tag));
};

const matchesPersonalAutomationOwner = (
  config: NotionAutomationConfig,
  meeting: MeetingHistory,
) => {
  if (!isPersonalMeeting(meeting)) return true;
  const ownerUserId = resolveMeetingOwnerUserId(meeting);
  return (
    ownerUserId === config.ownerUserId &&
    meeting.guildId === buildPersonalMeetingGuildId(config.ownerUserId)
  );
};

const isEligible = (
  config: NotionAutomationConfig,
  meeting: MeetingHistory,
  finishing: boolean,
) =>
  config.autoExportEnabled &&
  isCompletedMeeting(meeting, finishing) &&
  hasNotes(meeting) &&
  matchesPersonalAutomationOwner(config, meeting) &&
  matchesChannelFilter(config, meeting) &&
  matchesTagFilter(config, meeting);

const getErrorMessage = (error: unknown) =>
  error instanceof Error && error.message.trim().length > 0
    ? error.message
    : "Notion automation failed.";

const clearConfigError = async (
  config: NotionAutomationConfig,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  if (!config.lastError) return;
  await runNotionMutation(signal, () =>
    getNotionIntegrationRepository().writeAutomationConfig(
      {
        ...config,
        lastError: undefined,
        updatedAt: new Date().toISOString(),
      },
      signal,
    ),
  );
  signal?.throwIfAborted();
};

const recordConfigError = async (
  config: NotionAutomationConfig,
  error: unknown,
  signal?: AbortSignal,
) => {
  await runNotionMutation(signal, () =>
    getNotionIntegrationRepository().writeAutomationConfig(
      {
        ...config,
        lastError: getErrorMessage(error),
        updatedAt: new Date().toISOString(),
      },
      signal,
    ),
  );
  signal?.throwIfAborted();
};

const buildFailedExport = (params: {
  config: NotionAutomationConfig;
  meeting: MeetingHistory;
  existing?: NotionAutomationMeetingExport;
  signal?: AbortSignal;
  error: unknown;
}): NotionAutomationMeetingExport => ({
  guildId: params.meeting.guildId,
  channelId_timestamp: params.meeting.channelId_timestamp,
  ownerUserId: params.config.ownerUserId,
  notionPageId: params.existing?.notionPageId,
  notionPageUrl: params.existing?.notionPageUrl,
  notionWorkspaceId: params.existing?.notionWorkspaceId,
  exportedNotesVersion:
    params.existing?.exportedNotesVersion ?? params.meeting.notesVersion ?? 1,
  status: "failed",
  attemptCount: (params.existing?.attemptCount ?? 0) + 1,
  lastAttemptAt: new Date().toISOString(),
  lastExportedAt: params.existing?.lastExportedAt,
  lastError: getErrorMessage(params.error),
});

const writeFailure = async (params: {
  config: NotionAutomationConfig;
  meeting: MeetingHistory;
  existing?: NotionAutomationMeetingExport;
  signal?: AbortSignal;
  error: unknown;
}) => {
  await runNotionMutation(params.signal, () =>
    getNotionIntegrationRepository().writeAutomationMeetingExport(
      buildFailedExport(params),
      params.signal,
    ),
  );
  params.signal?.throwIfAborted();
  await recordConfigError(params.config, params.error, params.signal);
};

const getAutomationConfig = (guildId: string, signal?: AbortSignal) =>
  getNotionIntegrationRepository().getAutomationConfig(guildId, signal);

const throwNotionNotConfigured = () => {
  throw new NotionApiError(
    400,
    "notion_not_configured",
    "Notion export is not configured.",
  );
};

const throwAutomationNotConfigured = () => {
  throw new NotionApiError(
    404,
    "automation_not_configured",
    "Notion automation is not configured for this server.",
  );
};

const throwAutomationNotEligible = () => {
  throw new NotionApiError(
    400,
    "automation_not_eligible",
    "Notion automation is not enabled for this meeting.",
  );
};

const getRunnableAutomationConfig = async ({
  meeting,
  force,
  signal,
  finishing = false,
}: RunAutoExportParams) => {
  if (isRestrictedGuildMeeting(meeting)) {
    if (force) throwAutomationNotEligible();
    return undefined;
  }
  if (!appConfig.notion.enabled) {
    if (force) throwNotionNotConfigured();
    return undefined;
  }

  signal?.throwIfAborted();
  const config = await getAutomationConfig(meeting.guildId, signal);
  signal?.throwIfAborted();
  if (!config) {
    if (force) throwAutomationNotConfigured();
    return undefined;
  }

  if (!isEligible(config, meeting, finishing)) {
    if (force) throwAutomationNotEligible();
    return undefined;
  }

  return config;
};

const reserveNewAutomationExport = async (params: {
  existing?: NotionAutomationMeetingExport;
  signal?: AbortSignal;
  key: AutomationMeetingExportKey;
}) => {
  if (params.existing) return true;
  return getNotionIntegrationRepository().reserveAutomationMeetingExport(
    params.key,
    params.signal,
  );
};

const writeNotionAutomationExport = (params: {
  config: NotionAutomationConfig;
  meeting: MeetingHistory;
  existing?: NotionAutomationMeetingExport;
  signal?: AbortSignal;
}) => {
  if (params.existing?.notionPageId) {
    return syncMeetingToNotionAutomation({
      userId: params.config.ownerUserId,
      meeting: params.meeting,
      existing: params.existing,
      ...(params.signal ? { signal: params.signal } : {}),
    });
  }

  return exportMeetingToNotionAutomation({
    userId: params.config.ownerUserId,
    meeting: params.meeting,
    destinationPageId: params.config.destinationPageId,
    attemptCount: (params.existing?.attemptCount ?? 0) + 1,
    ...(params.signal ? { signal: params.signal } : {}),
  });
};

function isNotionMeetingAccessChanged(error: unknown) {
  return (
    error instanceof NotionApiError && error.code === "meeting_access_changed"
  );
}

async function handleAutoExportFailure(
  failure: Parameters<typeof writeFailure>[0],
  key: AutomationMeetingExportKey,
) {
  assertNotionOutcomeKnown(failure.error, failure.signal);
  if (!isNotionMeetingAccessChanged(failure.error)) {
    await writeFailure(failure);
  } else if (!failure.existing) {
    await runNotionMutation(failure.signal, () =>
      getNotionIntegrationRepository().deleteAutomationMeetingExport(key),
    );
  }
}

const runAutoExport = async (params: RunAutoExportParams) => {
  const config = await getRunnableAutomationConfig(params);
  if (!config) return undefined;

  const repository = getNotionIntegrationRepository();
  const key = {
    guildId: params.meeting.guildId,
    meetingId: params.meeting.channelId_timestamp,
  };
  params.signal?.throwIfAborted();
  const existing = await repository.getAutomationMeetingExport(
    key,
    params.signal,
  );
  params.signal?.throwIfAborted();
  if (existing && !params.force) return existing;

  const reserved = await runNotionMutation(params.signal, () =>
    reserveNewAutomationExport({ existing, key, signal: params.signal }),
  );
  params.signal?.throwIfAborted();
  if (!reserved) return undefined;

  try {
    const exported = await writeNotionAutomationExport({
      config,
      meeting: params.meeting,
      existing,
      signal: params.signal,
    });
    params.signal?.throwIfAborted();
    await clearConfigError(config, params.signal);
    return exported;
  } catch (error) {
    await handleAutoExportFailure(
      {
        config,
        meeting: params.meeting,
        existing,
        error,
        signal: params.signal,
      },
      key,
    );
    if (params.force) throw error;
    return undefined;
  }
};

export const maybeAutoExportCompletedMeeting = async (
  meeting: MeetingHistory,
  signal?: AbortSignal,
  finishing = false,
) => {
  try {
    await runAutoExport({ meeting, signal, finishing });
  } catch (error) {
    assertNotionOutcomeKnown(error, signal);
    console.warn("Notion auto-export failed", {
      guildId: meeting.guildId,
      meetingId: meeting.meetingId,
      error,
    });
  }
};

export const retryNotionAutomationExport = async (meeting: MeetingHistory) => {
  const exported = await runRuntimeApiOperation(
    `notion-retry:${randomUUID()}`,
    (operation) =>
      runAutoExport({ meeting, force: true, signal: operation.signal }),
  );
  if (!exported) {
    throw new NotionApiError(
      409,
      "automation_retry_conflict",
      "Notion automation retry is already in progress. Try again shortly.",
    );
  }
  return exported;
};

async function getAutomationSyncConfig(
  meeting: MeetingHistory,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (
    !appConfig.notion.enabled ||
    isRestrictedGuildMeeting(meeting) ||
    hasUnfinishedRecovery(meeting)
  )
    return;

  signal?.throwIfAborted();
  const config = await getAutomationConfig(meeting.guildId, signal);
  signal?.throwIfAborted();
  if (!config || !config.autoExportEnabled || !hasNotes(meeting)) return;
  if (!matchesPersonalAutomationOwner(config, meeting)) return;
  return config;
}

export const maybeAutoSyncMeetingNotes = async (
  meeting: MeetingHistory,
  signal?: AbortSignal,
) => {
  const config = await getAutomationSyncConfig(meeting, signal);
  if (!config) return;
  const repository = getNotionIntegrationRepository();
  const existing = await repository.getAutomationMeetingExport(
    {
      guildId: meeting.guildId,
      meetingId: meeting.channelId_timestamp,
    },
    signal,
  );
  signal?.throwIfAborted();
  if (!existing || existing.status !== "exported") return;
  if (existing.exportedNotesVersion >= (meeting.notesVersion ?? 1)) return;

  try {
    await syncMeetingToNotionAutomation({
      userId: config.ownerUserId,
      meeting,
      existing,
      ...(signal ? { signal } : {}),
    });
    signal?.throwIfAborted();
    await clearConfigError(config, signal);
  } catch (error) {
    assertNotionOutcomeKnown(error, signal);
    if (isNotionMeetingAccessChanged(error)) return;
    await writeFailure({ config, meeting, existing, error, signal });
  }
};
