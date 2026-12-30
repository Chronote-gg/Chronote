import { PublicationArchiveConflict } from "../types/meetingPublication";
import { marshall } from "@aws-sdk/util-dynamodb";
import {
  inventoryGuildShareIndexMetadataPage,
  getGuildShareIndexMetadataStrong,
  getMeetingUpdateDeliveryRepository,
} from "../db";
import type { MeetingUpdateDeliveryRepository } from "./meetingUpdateDeliveryRepository";
import { config } from "../services/configService";
import {
  getMeetingHistory as getMeetingHistoryRecord,
  getMeetingHistoryIncludingDeleted,
  replaceMeetingWithDeletedStub,
  getMeetingsForGuildInRange,
  getMeetingUsageForGuildInRange,
  getMeetingHistoryTimestampPage,
  getRecentMeetingsForChannel,
  getRecentMeetingsForGuild,
  updateMeetingArchive,
  updateMeetingAccessGrants,
  updateMeetingTags,
  writeMeetingHistory,
} from "../db";
import type { MeetingHistory, MeetingAccessGrant } from "../types/db";
import { MEETING_STATUS } from "../types/meetingLifecycle";
import { isDeepStrictEqual } from "node:util";
import {
  type DeletedStubPins,
  deletedStubPins,
  meetingDeletionRefusal,
  visibleMeeting,
  visibleMeetings,
} from "../utils/meetingDeletion";

import { getMockStore } from "./mockStore";

export type MeetingHistoryRepository = Pick<
  MeetingUpdateDeliveryRepository,
  "getStrong" | "updateContentAndDelivery"
> & {
  inventoryGuildShareMetadataPage: typeof inventoryGuildShareIndexMetadataPage;
  getGuildShareMetadataStrong: typeof getGuildShareIndexMetadataStrong;
  listByGuildTimestampPage: typeof getMeetingHistoryTimestampPage;
  /** Create-only; fails if the row already exists. */
  write: (history: MeetingHistory) => Promise<void>;
  get: (
    guildId: string,
    channelIdTimestamp: string,
    signal?: AbortSignal,
  ) => Promise<MeetingHistory | undefined>;
  listRecentByGuild: (
    guildId: string,
    limit?: number,
    options?: {
      archivedOnly?: boolean;
      includeArchived?: boolean;
      confirmCurrent?: boolean;
      signal?: AbortSignal;
    },
  ) => Promise<MeetingHistory[]>;
  listByGuildTimestampRange: (
    guildId: string,
    startTimestamp: string,
    endTimestamp: string,
    limit?: number,
    signal?: AbortSignal,
    confirmCurrent?: boolean,
  ) => Promise<MeetingHistory[]>;
  /** Includes deleted stubs: usage counting is the only reader that sees them. */
  listUsageByGuildTimestampRange: (
    guildId: string,
    startTimestamp: string,
    endTimestamp: string,
  ) => Promise<MeetingHistory[]>;
  listRecentByChannel: (
    guildId: string,
    channelId: string,
    limit?: number,
    options?: {
      archivedOnly?: boolean;
      includeArchived?: boolean;
      signal?: AbortSignal;
    },
  ) => Promise<MeetingHistory[]>;
  getIncludingDeleted: (
    guildId: string,
    channelIdTimestamp: string,
  ) => Promise<MeetingHistory | undefined>;
  /** Fails when a guard refuses or a pinned background writer's state moved. */
  replaceWithDeletedStub: (
    stub: MeetingHistory,
    pins: DeletedStubPins,
  ) => Promise<boolean>;
  updateArchive: (params: {
    guildId: string;
    channelId_timestamp: string;
    archived: boolean;
    archivedByUserId: string;
    expectedAccessVersion?: number;
  }) => Promise<boolean>;
  updateTags: (
    guildId: string,
    channelIdTimestamp: string,
    tags: string[],
    expectedAccessVersion: number,
  ) => Promise<boolean>;
  updateAccessGrants: (params: {
    guildId: string;
    channelId_timestamp: string;
    accessGrants: MeetingAccessGrant[];
  }) => Promise<boolean>;
};

const filterArchivedMeetings = (
  meetings: MeetingHistory[],
  options?: { archivedOnly?: boolean; includeArchived?: boolean },
) => {
  if (options?.archivedOnly) {
    return meetings.filter((meeting) => Boolean(meeting.archivedAt));
  }
  if (options?.includeArchived) {
    return meetings;
  }
  return meetings.filter((meeting) => !meeting.archivedAt);
};

const ownedOperations = {
  getStrong: (
    ...args: Parameters<MeetingUpdateDeliveryRepository["getStrong"]>
  ) => getMeetingUpdateDeliveryRepository().getStrong(...args),
  updateContentAndDelivery: (
    ...args: Parameters<
      MeetingUpdateDeliveryRepository["updateContentAndDelivery"]
    >
  ) => getMeetingUpdateDeliveryRepository().updateContentAndDelivery(...args),
};
// GuildTimestampIndex is eventually consistent. Its rows identify candidates;
// only the current base-table rows can authorize content returned to a reader.
async function readCurrentMeetingRows(
  meetings: MeetingHistory[],
  signal?: AbortSignal,
) {
  const current: MeetingHistory[] = [];
  const batchSize = 10;
  for (let index = 0; index < meetings.length; index += batchSize) {
    signal?.throwIfAborted();
    const batch = await Promise.all(
      meetings
        .slice(index, index + batchSize)
        .map((meeting) =>
          getMeetingHistoryRecord(
            meeting.guildId,
            meeting.channelId_timestamp,
            signal,
          ),
        ),
    );
    signal?.throwIfAborted();
    current.push(...batch.filter((meeting) => meeting !== undefined));
  }
  return current;
}

const realRepository: MeetingHistoryRepository = {
  inventoryGuildShareMetadataPage: inventoryGuildShareIndexMetadataPage,
  getGuildShareMetadataStrong: getGuildShareIndexMetadataStrong,
  ...ownedOperations,
  listByGuildTimestampPage: getMeetingHistoryTimestampPage,
  write: writeMeetingHistory,
  get: getMeetingHistoryRecord,
  listRecentByGuild: async (guildId, limit, options) => {
    const candidates = await getRecentMeetingsForGuild(
      guildId,
      limit,
      options?.signal,
    );
    const meetings = options?.confirmCurrent
      ? await readCurrentMeetingRows(candidates, options.signal)
      : candidates;
    const active = meetings.filter(
      (meeting) => meeting.status !== MEETING_STATUS.CANCELLED,
    );
    return filterArchivedMeetings(active, options);
  },
  listByGuildTimestampRange: async (
    guildId,
    startTimestamp,
    endTimestamp,
    limit,
    signal,
    confirmCurrent,
  ) => {
    const candidates = await getMeetingsForGuildInRange(
      guildId,
      startTimestamp,
      endTimestamp,
      limit,
      signal,
    );
    const meetings = confirmCurrent
      ? await readCurrentMeetingRows(candidates, signal)
      : candidates;
    return meetings.filter(
      (meeting) => meeting.status !== MEETING_STATUS.CANCELLED,
    );
  },
  listUsageByGuildTimestampRange: async (
    guildId,
    startTimestamp,
    endTimestamp,
  ) =>
    (
      await getMeetingUsageForGuildInRange(
        guildId,
        startTimestamp,
        endTimestamp,
      )
    ).filter((meeting) => meeting.status !== MEETING_STATUS.CANCELLED),
  listRecentByChannel: async (guildId, channelId, limit, options) => {
    const meetings = await getRecentMeetingsForChannel(
      guildId,
      channelId,
      limit,
      options?.signal,
    );
    const active = meetings.filter(
      (meeting) => meeting.status !== MEETING_STATUS.CANCELLED,
    );
    return filterArchivedMeetings(active, options);
  },
  getIncludingDeleted: getMeetingHistoryIncludingDeleted,
  replaceWithDeletedStub: replaceMeetingWithDeletedStub,
  updateArchive: updateMeetingArchive,
  updateTags: updateMeetingTags,
  updateAccessGrants: updateMeetingAccessGrants,
};

const findVisibleMockIndex = (
  items: MeetingHistory[],
  channelIdTimestamp: string,
) =>
  items.findIndex(
    (item) =>
      item.channelId_timestamp === channelIdTimestamp && !item.deletedAt,
  );

const mockRepository: MeetingHistoryRepository = {
  async inventoryGuildShareMetadataPage() {
    throw new Error(
      "Historical repair requires an explicit real repository target",
    );
  },
  async getGuildShareMetadataStrong() {
    throw new Error(
      "Historical repair requires an explicit real repository target",
    );
  },
  ...ownedOperations,
  async listByGuildTimestampPage(guildId, options) {
    options.signal?.throwIfAborted();
    if (!Number.isInteger(options.limit) || options.limit <= 0)
      throw new Error("Page limit must be a positive integer");
    const records = visibleMeetings(
      getMockStore().meetingHistoryByGuild.get(guildId) ?? [],
    )
      .filter(
        (record) =>
          record.timestamp >= options.startTimestamp &&
          record.timestamp <= options.endTimestamp,
      )
      .sort(
        (a, b) =>
          b.timestamp.localeCompare(a.timestamp) ||
          b.channelId_timestamp.localeCompare(a.channelId_timestamp),
      );
    const cursorTimestamp = options.cursor?.timestamp?.S;
    const cursorKey = options.cursor?.channelId_timestamp?.S;
    const remaining =
      cursorTimestamp && cursorKey
        ? records.filter(
            (record) =>
              record.timestamp.localeCompare(cursorTimestamp) < 0 ||
              (record.timestamp === cursorTimestamp &&
                record.channelId_timestamp.localeCompare(cursorKey) < 0),
          )
        : records;
    const items = remaining.slice(0, options.limit).map((record) => ({
      record: {
        guildId: record.guildId,
        channelId_timestamp: record.channelId_timestamp,
        timestamp: record.timestamp,
        meetingId: record.meetingId,
      },
      cursorAfter: marshall({
        guildId: record.guildId,
        timestamp: record.timestamp,
        channelId_timestamp: record.channelId_timestamp,
      }),
    }));
    return {
      items,
      nextCursor:
        items.length < remaining.length ? items.at(-1)?.cursorAfter : undefined,
    };
  },
  async write(history) {
    const store = getMockStore();
    const existing = store.meetingHistoryByGuild.get(history.guildId) ?? [];
    const idx = existing.findIndex(
      (item) => item.channelId_timestamp === history.channelId_timestamp,
    );
    if (idx >= 0) throw new Error("Meeting history already exists");
    existing.push(history);
    store.meetingHistoryByGuild.set(history.guildId, existing);
  },
  async get(guildId, channelIdTimestamp, signal) {
    signal?.throwIfAborted();
    const items = getMockStore().meetingHistoryByGuild.get(guildId) ?? [];
    return visibleMeeting(
      items.find((item) => item.channelId_timestamp === channelIdTimestamp),
    );
  },
  async listRecentByGuild(guildId, limit = 10, options) {
    options?.signal?.throwIfAborted();
    const items = visibleMeetings(
      getMockStore().meetingHistoryByGuild.get(guildId) ?? [],
    );
    const active = items.filter(
      (item) => item.status !== MEETING_STATUS.CANCELLED,
    );
    return filterArchivedMeetings(active, options)
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, limit);
  },
  async listRecentByChannel(guildId, channelId, limit = 5, options) {
    options?.signal?.throwIfAborted();
    const items = visibleMeetings(
      getMockStore().meetingHistoryByGuild.get(guildId) ?? [],
    );
    const active = items
      .filter((item) => item.channelId === channelId)
      .filter((item) => item.status !== MEETING_STATUS.CANCELLED);
    return filterArchivedMeetings(active, options)
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, limit);
  },
  async listByGuildTimestampRange(
    guildId,
    startTimestamp,
    endTimestamp,
    limit,
  ) {
    const items = visibleMeetings(
      getMockStore().meetingHistoryByGuild.get(guildId) ?? [],
    );
    return items
      .filter((item) => {
        if (!item.timestamp) return false;
        if (item.status === MEETING_STATUS.CANCELLED) return false;
        return (
          item.timestamp >= startTimestamp && item.timestamp <= endTimestamp
        );
      })
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, limit);
  },
  async listUsageByGuildTimestampRange(guildId, startTimestamp, endTimestamp) {
    return (getMockStore().meetingHistoryByGuild.get(guildId) ?? []).filter(
      (item) =>
        item.status !== MEETING_STATUS.CANCELLED &&
        item.timestamp >= startTimestamp &&
        item.timestamp <= endTimestamp,
    );
  },
  async getIncludingDeleted(guildId, channelIdTimestamp) {
    return (getMockStore().meetingHistoryByGuild.get(guildId) ?? []).find(
      (item) => item.channelId_timestamp === channelIdTimestamp,
    );
  },
  async replaceWithDeletedStub(stub, pins) {
    const items = getMockStore().meetingHistoryByGuild.get(stub.guildId) ?? [];
    const idx = findVisibleMockIndex(items, stub.channelId_timestamp);
    if (
      idx === -1 ||
      !isDeepStrictEqual(deletedStubPins(items[idx]), pins) ||
      meetingDeletionRefusal(items[idx], Math.floor(Date.now() / 1000))
    )
      return false;
    items[idx] = stub;
    return true;
  },
  async updateTags(guildId, channelIdTimestamp, tags, expectedAccessVersion) {
    const items = getMockStore().meetingHistoryByGuild.get(guildId) ?? [];
    const idx = findVisibleMockIndex(items, channelIdTimestamp);
    if (idx === -1 || (items[idx].accessVersion ?? 0) !== expectedAccessVersion)
      return false;
    items[idx] = { ...items[idx], tags };
    getMockStore().meetingHistoryByGuild.set(guildId, items);
    return true;
  },
  async updateArchive({
    guildId,
    channelId_timestamp,
    archived,
    archivedByUserId,
    expectedAccessVersion,
  }) {
    const items = getMockStore().meetingHistoryByGuild.get(guildId) ?? [];
    const idx = findVisibleMockIndex(items, channelId_timestamp);
    if (idx === -1) return false;
    const now = new Date().toISOString();
    const existing = items[idx];
    if (
      expectedAccessVersion !== undefined &&
      (existing.accessVersion ?? 0) !== expectedAccessVersion
    )
      return false;
    if (existing.publicationRepair?.kind === "running")
      throw new PublicationArchiveConflict();
    items[idx] = {
      ...existing,
      archivedAt: archived ? now : undefined,
      archivedByUserId: archived ? archivedByUserId : undefined,
      updatedAt: now,
    };
    getMockStore().meetingHistoryByGuild.set(guildId, items);
    return true;
  },
  async updateAccessGrants(params) {
    const items =
      getMockStore().meetingHistoryByGuild.get(params.guildId) ?? [];
    const idx = findVisibleMockIndex(items, params.channelId_timestamp);
    if (idx === -1) return false;
    items[idx] = {
      ...items[idx],
      accessGrants: params.accessGrants,
      updatedAt: new Date().toISOString(),
    };
    getMockStore().meetingHistoryByGuild.set(params.guildId, items);
    return true;
  },
};

export function getMeetingHistoryRepository(): MeetingHistoryRepository {
  return config.mock.enabled ? mockRepository : realRepository;
}
