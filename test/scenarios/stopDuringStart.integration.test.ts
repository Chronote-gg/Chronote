/** @jest-environment node */
/**
 * A /leave pressed while this worker is still starting the meeting goes the
 * whole way: the interaction writes the end request on the real lease, the
 * real renewal reads it, and the start cancels before any capture begins.
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import type { VoiceConnection } from "@discordjs/voice";
import { Collection, type RepliableInteraction } from "discord.js";
import { stopStartingSession } from "../../src/botStartingSessionStop";
import type { MeetingInitOptions } from "../../src/meetings";
import { autoRecordJoinSuppressionService } from "../../src/services/autoRecordJoinSuppressionService";
import { createMeetingLeaseService } from "../../src/services/meetingLease";
import { createMeetingStart } from "../../src/services/meetingStart";
import type { MeetingData } from "../../src/types/meeting-data";
import { dismissalCancellationReason } from "../../src/utils/meetingLifecycle";
import { createLeaseTables } from "../repositories/meetingLeaseDynamo.fixture";
import {
  describeLocalDynamo,
  localDynamoClient,
} from "../repositories/workerRegistryDynamo.fixture";

const GUILD = "synthetic-start-stop-guild";
const MEETING = "synthetic-start-stop-meeting";
const USER = "synthetic-start-stop-user";
const AUTO_GUILD = "synthetic-start-dismiss-guild";
const AUTO_MEETING = "synthetic-start-dismiss-meeting";
const BUTTON_GUILD = "synthetic-start-button-guild";
const BUTTON_MEETING = "synthetic-start-button-meeting";
const ENDED_REPLY = "The recording has ended. Notes will follow.";
const VOICE = "synthetic-voice";
const START_DEADLINE_MS = 30_000;

describeLocalDynamo("a stop pressed during a start", () => {
  const client = localDynamoClient();
  const realSend = DynamoDBClient.prototype.send;
  let harness: Awaited<ReturnType<typeof createLeaseTables>>;

  beforeAll(async () => {
    harness = await createLeaseTables(client);
    // The interaction side reads and writes the lease through db.ts; point it
    // at the same table, through the client that created it: DynamoDB Local
    // keeps a separate set of tables per region unless it is started shared.
    jest.spyOn(DynamoDBClient.prototype, "send").mockImplementation(function (
      this: DynamoDBClient,
      ...args: Parameters<DynamoDBClient["send"]>
    ) {
      const input: { TableName?: string } = args[0].input;
      if (input.TableName?.endsWith("ActiveMeetingTable")) {
        input.TableName = harness.tables.activeMeeting;
      } else if (input.TableName?.endsWith("DeploymentControlTable")) {
        input.TableName = harness.tables.deploymentControl;
      } else {
        return Reflect.apply(realSend, this, args);
      }
      return Reflect.apply(realSend, client, args);
    } as never);
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await harness.dispose?.();
    client.destroy();
  });

  /** Starts a meeting whose voice join is interrupted by `stop`, pressed against the real lease. */
  async function startInterruptedBy(
    stop: (guildId: string, meetingId: string) => Promise<void>,
    session: { guildId: string; meetingId: string; isAutoRecording: boolean },
  ) {
    let renewal: (() => Promise<void>) | undefined;
    const lease = createMeetingLeaseService({
      repository: harness.repository,
      instanceId: () => "synthetic-start-stop-worker",
      nowMs: Date.now,
      schedule(run) {
        renewal = run;
        return () => {
          renewal = undefined;
        };
      },
    });
    const meeting = {
      meetingId: session.meetingId,
      guildId: session.guildId,
      isAutoRecording: session.isAutoRecording,
      finished: false,
      finishing: false,
      participants: new Map(),
      onEndMeeting: jest.fn(),
    } as unknown as MeetingData;
    const endMeeting = jest.fn();
    const transitionMeetingHistory = jest.fn(async () => "applied" as const);
    const start = createMeetingStart({
      lease,
      history: { transitionMeetingHistory },
      requestCaptureProtection: async () => undefined,
      releaseCaptureProtection: () => undefined,
      joinVoice: async () => {
        await stop(session.guildId, session.meetingId);
        await renewal!();
        return {} as VoiceConnection;
      },
      leaveVoice: () => undefined,
      dropVoiceLocally: () => undefined,
      waitForVoiceReceiveReady: async (_connection, signal) => !signal.aborted,
      buildMeetingSession: async (
        _options,
        _reservation,
        _connection,
        _signal,
        hooks,
      ) => {
        await hooks?.beforeCapture?.(() => {});
        return meeting;
      },
      disposeFailedSession: async () => true,
      startDeadline: () => AbortSignal.timeout(START_DEADLINE_MS),
      captureEndHandlers: () => ({
        onLost: () => undefined,
        onCapReached: () => undefined,
      }),
      endMeeting,
      indexMeeting: async () => undefined,
      nowMs: Date.now,
    });
    const options: Partial<MeetingInitOptions> = {
      meetingId: session.meetingId,
      sessionMode: "meeting",
      isAutoRecording: session.isAutoRecording,
      guild: { id: session.guildId } as never,
      voiceChannel: {
        id: VOICE,
        name: "Voice",
        members: new Collection([
          [USER, { id: USER, user: { id: USER, bot: false } }],
        ]),
      } as never,
      textChannel: { id: "synthetic-text" } as never,
      creator: { id: USER } as never,
      startTriggeredByUserId: USER,
      transcribeMeeting: true,
      generateNotes: true,
    };
    const outcome = await start
      .startMeetingSession(options as MeetingInitOptions)
      .then(
        () => "started",
        (error: Error) => error.message,
      );
    return { endMeeting, outcome, transitionMeetingHistory };
  }

  const responses = () => ({
    deferReply: jest.fn(async () => undefined),
    editReply: jest.fn(async () => undefined),
  });

  test("an end request during a start cancels before capture", async () => {
    const leave = {
      user: { id: USER },
      guild: { members: { fetch: async () => null } },
      options: { getBoolean: () => true },
      isButton: () => false,
      isChatInputCommand: () => true,
      isUserContextMenuCommand: () => false,
      ...responses(),
    };
    const { endMeeting, outcome, transitionMeetingHistory } =
      await startInterruptedBy(
        (guildId, meetingId) =>
          stopStartingSession(
            leave as unknown as RepliableInteraction,
            guildId,
            meetingId,
          ),
        { guildId: GUILD, meetingId: MEETING, isAutoRecording: false },
      );

    expect(leave.editReply).toHaveBeenCalledWith(
      "Chronote is still joining. Your stop request has been queued.",
    );
    expect(outcome).toBe("Recording start stopped before capture");
    expect(endMeeting).not.toHaveBeenCalled();
    expect(transitionMeetingHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        patch: expect.objectContaining({
          status: "cancelled",
          endReason: "leave_command",
          endTriggeredByUserId: USER,
          capture: { kind: "not_started" },
        }),
      }),
    );
  });

  test("an earlier meeting's End button pressed during a start queues no stop and gets the ended reply", async () => {
    const press = {
      user: { id: USER },
      guild: { members: { fetch: async () => null } },
      isButton: () => true,
      isChatInputCommand: () => false,
      isUserContextMenuCommand: () => false,
      reply: jest.fn(async () => undefined),
      ...responses(),
    };
    const { endMeeting } = await startInterruptedBy(
      (guildId, meetingId) =>
        stopStartingSession(
          press as unknown as RepliableInteraction,
          guildId,
          meetingId,
        ),
      {
        guildId: BUTTON_GUILD,
        meetingId: BUTTON_MEETING,
        isAutoRecording: false,
      },
    );

    expect(press.reply).toHaveBeenCalledWith({
      content: ENDED_REPLY,
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
    expect(press.deferReply).not.toHaveBeenCalled();
    expect(endMeeting).not.toHaveBeenCalled();
  });

  test("Stop recording during an auto-recording's start cancels it as a live dismissal does", async () => {
    const voiceMembers = new Collection([
      [USER, { id: USER, user: { id: USER, bot: false } }],
    ]);
    const dismiss = {
      user: { id: USER },
      guildId: AUTO_GUILD,
      guild: {
        members: { fetch: async () => null },
        channels: {
          cache: new Map([
            [VOICE, { isVoiceBased: () => true, members: voiceMembers }],
          ]),
        },
      },
      isButton: () => false,
      isChatInputCommand: () => false,
      isUserContextMenuCommand: () => true,
      ...responses(),
    };
    const { endMeeting, outcome, transitionMeetingHistory } =
      await startInterruptedBy(
        (guildId, meetingId) =>
          stopStartingSession(
            dismiss as unknown as RepliableInteraction,
            guildId,
            meetingId,
          ),
        { guildId: AUTO_GUILD, meetingId: AUTO_MEETING, isAutoRecording: true },
      );

    expect(outcome).toBe("Recording start stopped before capture");
    expect(endMeeting).not.toHaveBeenCalled();
    expect(transitionMeetingHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        patch: expect.objectContaining({
          status: "cancelled",
          endReason: "dismissed",
          cancellationReason: dismissalCancellationReason(USER),
          endTriggeredByUserId: USER,
          capture: { kind: "not_started" },
        }),
      }),
    );
    await expect(
      autoRecordJoinSuppressionService.read(AUTO_GUILD, VOICE),
    ).resolves.toMatchObject({
      meetingId: AUTO_MEETING,
      suppressed: true,
      reason: "explicit_end",
    });
  });
});
