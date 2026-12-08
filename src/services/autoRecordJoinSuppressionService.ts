import { getDeploymentControlRepository } from "../db";
import type { SuppressionRecord } from "../types/deploymentControl";
import type { MeetingData } from "../types/meeting-data";
import { MEETING_END_REASONS } from "../types/meetingLifecycle";

export type AutoRecordJoinSuppressionReason =
  "explicit_end" | "forced_disconnect";

type ChannelKey = string;

const buildChannelKey = (guildId: string, channelId: string): ChannelKey =>
  `${guildId}#${channelId}`;

export class AutoRecordJoinSuppressionService {
  async read(
    guildId: string,
    channelId: string,
  ): Promise<SuppressionRecord | undefined> {
    const row = await getDeploymentControlRepository().getRecord(
      `SUPPRESS#${guildId}`,
      `CHANNEL#${channelId}`,
    );
    if (row && row.recordType !== "suppression")
      throw new Error("Invalid suppression record");
    return row;
  }
  private suppressedChannels = new Map<
    ChannelKey,
    { reason: AutoRecordJoinSuppressionReason; createdAt: string }
  >();

  private nonBotMemberIdsByChannel = new Map<ChannelKey, Set<string>>();

  /** Writes still in flight per channel, so this worker admits no auto-join before one commits. */
  private pendingWrites = new Map<ChannelKey, number>();

  async shouldSuppressAutoJoin(
    guildId: string,
    channelId: string,
  ): Promise<boolean> {
    if (this.pendingWrites.has(buildChannelKey(guildId, channelId)))
      return true;
    return Boolean((await this.read(guildId, channelId))?.suppressed);
  }

  async suppressUntilEmpty(options: {
    guildId: string;
    channelId: string;
    nonBotMemberIds: string[];
    reason: AutoRecordJoinSuppressionReason;
    meetingId: string;
  }): Promise<boolean> {
    const key = buildChannelKey(options.guildId, options.channelId);

    const members = new Set(
      options.nonBotMemberIds.filter((memberId) => memberId.trim().length > 0),
    );
    if (members.size === 0) return false;

    this.pendingWrites.set(key, (this.pendingWrites.get(key) ?? 0) + 1);
    try {
      await this.persistSuppression(options);
    } finally {
      const remaining = (this.pendingWrites.get(key) ?? 1) - 1;
      if (remaining > 0) this.pendingWrites.set(key, remaining);
      else this.pendingWrites.delete(key);
    }

    this.suppressedChannels.set(key, {
      reason: options.reason,
      createdAt: new Date().toISOString(),
    });
    this.nonBotMemberIdsByChannel.set(key, members);
    return true;
  }

  private async persistSuppression(options: {
    guildId: string;
    channelId: string;
    reason: AutoRecordJoinSuppressionReason;
    meetingId: string;
  }): Promise<void> {
    let persisted = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const previous = await this.read(options.guildId, options.channelId);
      const record: SuppressionRecord = {
        pk: `SUPPRESS#${options.guildId}`,
        sk: `CHANNEL#${options.channelId}`,
        recordType: "suppression",
        protocolVersion: 1,
        guildId: options.guildId,
        channelId: options.channelId,
        meetingId: options.meetingId,
        createdAt: Math.floor(Date.now() / 1000),
        reason: options.reason,
        suppressed: true,
        version: (previous?.version ?? 0) + 1,
      };
      if (
        (await getDeploymentControlRepository().writeSuppression({
          record,
          expectedVersion: previous?.version,
        })) === "applied"
      ) {
        persisted = true;
        break;
      }
    }
    if (!persisted)
      throw new Error("Could not persist auto-record suppression");
  }

  async handleVoiceStateChange(options: {
    guildId: string;
    userId: string;
    isBot: boolean;
    oldChannelId?: string | null;
    newChannelId?: string | null;
  }): Promise<{
    clearedSuppression: boolean;
    clearedSuppressionInfo?: {
      reason: AutoRecordJoinSuppressionReason;
      createdAt: string;
    };
  }> {
    if (options.isBot) {
      return { clearedSuppression: false };
    }
    if (options.oldChannelId === options.newChannelId) {
      return { clearedSuppression: false };
    }

    let clearedSuppression = false;
    let clearedSuppressionInfo:
      | {
          reason: AutoRecordJoinSuppressionReason;
          createdAt: string;
        }
      | undefined;

    if (options.oldChannelId) {
      const oldKey = buildChannelKey(options.guildId, options.oldChannelId);
      const members = this.nonBotMemberIdsByChannel.get(oldKey);
      if (members) {
        members.delete(options.userId);
        const suppressionInfo = this.suppressedChannels.get(oldKey);
        if (members.size === 0 && suppressionInfo) {
          if (
            !(await this.clearIfEmpty({
              guildId: options.guildId,
              channelId: options.oldChannelId,
              nonBotMemberIds: () => [...members],
            }))
          )
            return { clearedSuppression: false };
          this.suppressedChannels.delete(oldKey);
          this.nonBotMemberIdsByChannel.delete(oldKey);
          clearedSuppression = true;
          clearedSuppressionInfo = suppressionInfo;
        }
      }
    }

    if (options.newChannelId) {
      const newKey = buildChannelKey(options.guildId, options.newChannelId);
      const members = this.nonBotMemberIdsByChannel.get(newKey);
      if (members) {
        members.add(options.userId);
      }
    }

    return { clearedSuppression, clearedSuppressionInfo };
  }

  async clearIfEmpty(options: {
    guildId: string;
    channelId: string;
    nonBotMemberIds: () => string[];
  }): Promise<boolean> {
    const previous = await this.read(options.guildId, options.channelId);
    if (!previous?.suppressed || options.nonBotMemberIds().length) return false;
    return (
      (await getDeploymentControlRepository().writeSuppression({
        record: {
          ...previous,
          suppressed: false,
          version: previous.version + 1,
        },
        expectedVersion: previous.version,
      })) === "applied"
    );
  }
}

export const autoRecordJoinSuppressionService =
  new AutoRecordJoinSuppressionService();

const EXPLICIT_STOP_REASONS: ReadonlyArray<MeetingData["endReason"]> = [
  MEETING_END_REASONS.BUTTON,
  MEETING_END_REASONS.WEB_UI,
  MEETING_END_REASONS.MCP,
  MEETING_END_REASONS.LIVE_VOICE,
  MEETING_END_REASONS.LEAVE_COMMAND,
  MEETING_END_REASONS.DISMISSED,
];

type AutoRecordStop = Pick<
  MeetingData,
  "guildId" | "voiceChannel" | "meetingId"
> & { isAutoRecording?: boolean };

export function isExplicitAutoRecordStop(
  meeting: AutoRecordStop,
  endReason: MeetingData["endReason"],
): boolean {
  return Boolean(
    meeting.isAutoRecording && EXPLICIT_STOP_REASONS.includes(endReason),
  );
}

/** An explicit stop of an auto-recording keeps the bot out of the channel until it empties. */
export async function persistExplicitMeetingStop(
  meeting: AutoRecordStop,
  endReason: MeetingData["endReason"],
) {
  if (!isExplicitAutoRecordStop(meeting, endReason)) return;
  await persistAutoRecordSuppression(meeting, "explicit_end");
}

export async function persistAutoRecordSuppression(
  meeting: AutoRecordStop,
  reason: "explicit_end" | "forced_disconnect",
): Promise<boolean> {
  if (!meeting.isAutoRecording) return false;
  const members = meeting.voiceChannel?.members;
  if (!members) return false;
  const nonBotMemberIds = members
    .filter((member) => !member.user.bot)
    .map((member) => member.id);
  return autoRecordJoinSuppressionService.suppressUntilEmpty({
    guildId: meeting.guildId,
    channelId: meeting.voiceChannel.id,
    nonBotMemberIds,
    reason,
    meetingId: meeting.meetingId,
  });
}
