import { mockFreeGuildLimits } from "../fixtures/meetingStart";
import { createUpgradeRecordingLimitNotice } from "../fixtures/recordingLimitNotice";
jest.mock("../../src/services/meetingUsageService", () => ({
  getRollingUsageForGuild: jest.fn(async () => ({
    usedSeconds: 240 * 60,
    meetings: [],
    windowStartIso: "2026-10-01T00:00:00Z",
  })),
  getRollingWindowMs: jest.fn(() => 7 * 86400000),
  getNextAvailableAt: jest.fn(() => "2026-10-13T00:00:00Z"),
}));
jest.mock("../../src/services/recordingLimitService", () => ({
  ...jest.requireActual("../../src/services/recordingLimitService"),
  encounterRecordingLimit: jest.fn(),
  notifyRecordingLimit: jest.fn(),
}));
import {
  buildManualMeetingStartedMessage,
  startManualMeetingFromChannels,
  handleAutoStartMeeting,
} from "../../src/commands/startMeeting";
import {
  encounterRecordingLimit,
  notifyRecordingLimit,
} from "../../src/services/recordingLimitService";
import {
  getGuildLimits,
  getLimitsForTier,
} from "../../src/services/subscriptionService";
import { getMeeting, hasMeeting, initializeMeeting } from "../../src/meetings";
import { resolveServerMeetingArtifactAccess } from "../../src/services/meetingArtifactAccessService";
import type { MeetingData } from "../../src/types/meeting-data";
import { MAXIMUM_MEETING_DURATION } from "../../src/constants";
import { GUIDED_DEMO_CONTEXT } from "../../src/services/chronoteDemo";
import type {
  Client,
  Guild,
  User,
  TextChannel,
  VoiceBasedChannel,
} from "discord.js";
const guild = {
  id: "guild-1",
  client: { user: { id: "bot-1" } },
  members: { cache: new Map([["bot-1", { id: "bot-1" }]]) },
} as unknown as Guild;
const textChannel = { send: jest.fn() } as unknown as TextChannel;
const voiceChannel = {
  id: "voice-1",
  name: "Voice",
  guild,
} as VoiceBasedChannel;
const client = { user: { id: "bot-1" } } as Client;
const ROLLING_CAP_ABOVE_RECORDED_USAGE_MINUTES = 10_000;
const creator = { id: "actor-1" } as User;
beforeEach(() => {
  jest.clearAllMocks();
  mockFreeGuildLimits();
  jest
    .mocked(encounterRecordingLimit)
    .mockImplementation(async (input) =>
      createUpgradeRecordingLimitNotice(input),
    );
});
test.each(["manual_command", "mcp"] as const)(
  "%s refusal captures the shared encounter without starting a recording",
  async (startReason) => {
    const result = await startManualMeetingFromChannels({
      client,
      guild,
      textChannel,
      voiceChannel,
      creator,
      startReason,
      startTriggeredByUserId: creator.id,
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("Unexpected recording");
    expect(result.recordingLimitNotice).toBeDefined();
    expect(result.error).toContain("Try again after");
    expect(encounterRecordingLimit).toHaveBeenCalledTimes(1);
    expect(encounterRecordingLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        limitType: "weekly_recording",
        limitSurface: startReason === "mcp" ? "mcp_start" : "manual_start",
        outcome: "blocked_start",
        guildId: "guild-1",
        userId: "actor-1",
        limitMinutes: 240,
        usedMinutes: 240,
      }),
    );
    expect(textChannel.send).not.toHaveBeenCalled();
    expect(initializeMeeting).not.toHaveBeenCalled();
  },
);
test("a control fenced during held limits cannot enter meeting initialization", async () => {
  let release!: () => void;
  let enter!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const limits = await getGuildLimits(guild.id);
  jest.mocked(getGuildLimits).mockImplementationOnce(async () => {
    enter();
    await held;
    return {
      ...limits,
      limits: { ...limits.limits, maxMeetingMinutesRolling: 0 },
    };
  });
  jest
    .mocked(initializeMeeting)
    .mockResolvedValue({ guildId: guild.id, meetingId: "synthetic" } as never);
  const controller = new AbortController();
  const starting = startManualMeetingFromChannels({
    client,
    guild,
    textChannel,
    voiceChannel,
    creator,
    startTriggeredByUserId: creator.id,
    startSignal: controller.signal,
    assertStartAllowed: async () => controller.signal.throwIfAborted(),
  });
  await started;
  controller.abort(new Error("control claim lost"));
  release();
  await expect(starting).rejects.toThrow("control claim lost");
  expect(initializeMeeting).not.toHaveBeenCalled();
  expect(textChannel.send).not.toHaveBeenCalled();
});

test("auto refusal passes a real trigger to the shared delivery policy", async () => {
  await expect(
    handleAutoStartMeeting(client, voiceChannel, textChannel, {
      startTriggeredByUserId: creator.id,
    }),
  ).resolves.toBe(false);
  expect(notifyRecordingLimit).toHaveBeenCalledWith(
    expect.objectContaining({
      limitSurface: "auto_start",
      outcome: "blocked_start",
      userId: "actor-1",
      usedMinutes: 240,
    }),
    textChannel,
  );
  expect(initializeMeeting).not.toHaveBeenCalled();
});

test.each([
  ["voice-1", false],
  ["other-voice", true],
])(
  "auto-record reports a late local conflict only for a different voice channel (%s)",
  async (activeVoiceChannelId, sendsNotice) => {
    mockFreeGuildLimits(ROLLING_CAP_ABOVE_RECORDED_USAGE_MINUTES);
    const limits = await getGuildLimits(guild.id);
    jest.mocked(getGuildLimits).mockImplementationOnce(async () => {
      // Another local start wins after this attempt already read an empty lease.
      jest.mocked(hasMeeting).mockReturnValueOnce(true);
      jest.mocked(getMeeting).mockReturnValueOnce({
        voiceChannel: { id: activeVoiceChannelId },
        finished: false,
      } as MeetingData);
      return limits;
    });

    await expect(
      handleAutoStartMeeting(client, voiceChannel, textChannel),
    ).resolves.toBe(false);
    expect(initializeMeeting).not.toHaveBeenCalled();
    expect(textChannel.send).toHaveBeenCalledTimes(sendsNotice ? 1 : 0);
    if (sendsNotice) {
      expect(textChannel.send).toHaveBeenCalledWith(
        "Cannot start auto-recording in **Voice** - the bot is already recording in another channel.",
      );
    }
  },
);
test("a manual start shows the capture time and controls", () => {
  const pending = {
    captureStartedAt: new Date("2026-10-16T00:00:03Z"),
    voiceChannel,
    startTime: new Date("2026-10-16T00:00:00Z"),
  } as MeetingData;
  const message = buildManualMeetingStartedMessage(pending, null);
  expect(message.embeds[0].toJSON()).toMatchObject({
    title: "Meeting Started",
    description: "The meeting has started in **Voice**.",
    fields: expect.arrayContaining([
      {
        name: "Audio Capture Started",
        value: `<t:${Date.parse("2026-10-16T00:00:03Z") / 1000}:F>`,
      },
    ]),
  });
  expect(message.components[0].components[0].toJSON()).toMatchObject({
    custom_id: "end_meeting",
  });
});

test("a manual start without attached capture omits the audio timestamp", () => {
  const meeting = {
    voiceChannel,
    startTime: new Date("2026-10-16T00:00:00Z"),
  } as MeetingData;
  const message = buildManualMeetingStartedMessage(meeting, null);
  expect(message.embeds[0].toJSON().fields).not.toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "Audio Capture Started" }),
    ]),
  );
});

test("auto-record skips the start notice if the meeting ends during the artifact access lookup", async () => {
  mockFreeGuildLimits(ROLLING_CAP_ABOVE_RECORDED_USAGE_MINUTES);
  const meeting = {
    guildId: guild.id,
    meetingId: "auto-1",
    voiceChannel,
    textChannel,
    startTime: new Date("2026-10-16T00:00:00Z"),
    finishing: false,
  } as MeetingData;
  jest.mocked(initializeMeeting).mockResolvedValue(meeting);
  jest
    .mocked(resolveServerMeetingArtifactAccess)
    .mockImplementationOnce(async () => {
      meeting.finishing = true;
      return { transcriptAccessEnabled: false, audioAccessEnabled: false };
    });

  await expect(
    handleAutoStartMeeting(client, voiceChannel, textChannel),
  ).resolves.toBe(true);
  expect(textChannel.send).not.toHaveBeenCalled();
});

test("auto-record briefly backs off after voice readiness fails and limits notices", async () => {
  const { RecordingVoiceNotReadyError } =
    await import("../../src/services/voiceSession");
  const failingChannel = { ...voiceChannel, id: "voice-readiness-test" };
  const notices = { ...textChannel, id: "voice-readiness-notices" };
  mockFreeGuildLimits(ROLLING_CAP_ABOVE_RECORDED_USAGE_MINUTES);
  jest
    .mocked(initializeMeeting)
    .mockRejectedValueOnce(new RecordingVoiceNotReadyError())
    .mockRejectedValueOnce(new RecordingVoiceNotReadyError());
  jest.useFakeTimers();
  try {
    await expect(
      handleAutoStartMeeting(client, failingChannel, notices),
    ).resolves.toBe(false);
    await expect(
      handleAutoStartMeeting(client, { ...failingChannel }, { ...notices }),
    ).resolves.toBe(false);
    expect(initializeMeeting).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(5_000);
    await expect(
      handleAutoStartMeeting(client, { ...failingChannel }, { ...notices }),
    ).resolves.toBe(false);
    expect(initializeMeeting).toHaveBeenCalledTimes(2);
    expect(textChannel.send).toHaveBeenCalledTimes(1);
    expect(textChannel.send).toHaveBeenCalledWith(
      "Recording did not start because Discord voice did not become ready.",
    );
    jest.advanceTimersByTime(60_000);
  } finally {
    jest.useRealTimers();
  }
});

test.each([false, true])(
  "an auto start enforces the tier cap and only pings the demo starter (demo=%s)",
  async (guidedDemo) => {
    const starter = "200000000000000001";
    const freeLimits = getLimitsForTier("free");
    mockFreeGuildLimits(ROLLING_CAP_ABOVE_RECORDED_USAGE_MINUTES);
    jest.mocked(initializeMeeting).mockResolvedValue({
      guildId: guild.id,
      meetingId: "auto-1",
      voiceChannel,
      textChannel,
      startTime: new Date("2026-10-16T00:00:00Z"),
    } as never);
    jest
      .mocked(textChannel.send)
      .mockResolvedValue({ id: "start-message" } as never);

    await expect(
      handleAutoStartMeeting(client, voiceChannel, textChannel, {
        startTriggeredByUserId: starter,
        guidedDemo,
      }),
    ).resolves.toBe(true);

    expect(freeLimits.maxMeetingDurationMs).toBeLessThan(
      MAXIMUM_MEETING_DURATION,
    );
    expect(initializeMeeting).toHaveBeenCalledWith(
      expect.objectContaining({
        isAutoRecording: true,
        skipAutoRecordCancellation: guidedDemo,
        meetingContext: guidedDemo ? GUIDED_DEMO_CONTEXT : undefined,
        maxMeetingDurationMs: freeLimits.maxMeetingDurationMs,
        maxMeetingDurationPretty: freeLimits.maxMeetingDurationPretty,
      }),
    );
    const payload = jest.mocked(textChannel.send).mock.calls[0][0];
    if (guidedDemo) {
      expect(payload).toMatchObject({
        content: `<@${starter}> Your Chronote demo recording has started.`,
        allowedMentions: { parse: [], users: [starter] },
      });
    } else {
      expect(payload).not.toHaveProperty("content");
      expect(payload).not.toHaveProperty("allowedMentions");
    }
    expect(payload).toMatchObject({
      embeds: [
        expect.objectContaining({
          data: expect.objectContaining({
            title: "🔴 Auto-Recording Started",
            description: "Auto-recording has started in **Voice**.",
          }),
        }),
      ],
    });
  },
);
