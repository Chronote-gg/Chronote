import { config } from "../services/configService";
import {
  deleteMeetingShareByMeetingId,
  deleteMeetingShareByShareId,
  getMeetingShareByMeetingId,
  getMeetingShareByShareId,
  writeMeetingShare,
  writeMeetingShareByMeeting,
} from "../db";
import type {
  MeetingShareByMeetingRecord,
  MeetingShareRecord,
} from "../types/db";
import { getMockStore } from "./mockStore";

export type MeetingShareRepository = {
  getByShareId: (
    guildId: string,
    shareId: string,
  ) => Promise<MeetingShareRecord | undefined>;
  getByMeetingId: (
    guildId: string,
    meetingId: string,
  ) => Promise<MeetingShareByMeetingRecord | undefined>;
  write: (records: {
    share: MeetingShareRecord;
    byMeeting: MeetingShareByMeetingRecord;
    expectedShareId?: string;
  }) => Promise<boolean>;
  delete: (params: {
    guildId: string;
    meetingId: string;
    shareId: string;
  }) => Promise<boolean>;
};

const realRepository: MeetingShareRepository = {
  async getByShareId(guildId, shareId) {
    return getMeetingShareByShareId(guildId, shareId);
  },
  async getByMeetingId(guildId, meetingId) {
    return getMeetingShareByMeetingId(guildId, meetingId);
  },
  async write({ share, byMeeting, expectedShareId }) {
    await writeMeetingShare(share);
    const updated = await writeMeetingShareByMeeting(
      byMeeting,
      expectedShareId,
    );
    if (updated && expectedShareId && expectedShareId !== share.shareId)
      await deleteMeetingShareByShareId(share.guildId, expectedShareId);
    return updated;
  },
  async delete({ guildId, meetingId, shareId }) {
    const deleted = await deleteMeetingShareByMeetingId(
      guildId,
      meetingId,
      shareId,
    );
    if (deleted) await deleteMeetingShareByShareId(guildId, shareId);
    return deleted;
  },
};

const buildShareKey = (guildId: string, shareId: string) =>
  `${guildId}#${shareId}`;

const buildMeetingKey = (guildId: string, meetingId: string) =>
  `${guildId}#${meetingId}`;

const mockRepository: MeetingShareRepository = {
  async getByShareId(guildId, shareId) {
    const key = buildShareKey(guildId, shareId);
    return getMockStore().meetingSharesByShareKey.get(key);
  },
  async getByMeetingId(guildId, meetingId) {
    const key = buildMeetingKey(guildId, meetingId);
    return getMockStore().meetingSharesByMeetingKey.get(key);
  },
  async write({ share, byMeeting, expectedShareId }) {
    const store = getMockStore();
    const meetingKey = buildMeetingKey(byMeeting.guildId, byMeeting.meetingId);
    if (
      store.meetingSharesByMeetingKey.get(meetingKey)?.shareId !==
      expectedShareId
    )
      return false;
    store.meetingSharesByShareKey.set(
      buildShareKey(share.guildId, share.shareId),
      share,
    );
    store.meetingSharesByMeetingKey.set(meetingKey, byMeeting);
    if (expectedShareId && expectedShareId !== share.shareId)
      store.meetingSharesByShareKey.delete(
        buildShareKey(share.guildId, expectedShareId),
      );
    return true;
  },
  async delete({ guildId, meetingId, shareId }) {
    const store = getMockStore();
    const meetingKey = buildMeetingKey(guildId, meetingId);
    if (store.meetingSharesByMeetingKey.get(meetingKey)?.shareId !== shareId)
      return false;
    store.meetingSharesByShareKey.delete(buildShareKey(guildId, shareId));
    store.meetingSharesByMeetingKey.delete(meetingKey);
    return true;
  },
};

export function getMeetingShareRepository(): MeetingShareRepository {
  return config.mock.enabled ? mockRepository : realRepository;
}
