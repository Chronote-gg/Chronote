/** @jest-environment node */
import { performance } from "node:perf_hooks";
import type { FinishWakeup } from "../../src/services/dispatchNotesFinish";
import { pause, Scenario, SERVER_A, spokenPcm } from "./harness/scenario";

const requestedSeconds = Number(process.env.SANDBOX_FIXTURE_SECONDS ?? 12);
const MAX_FIXTURE_SECONDS = 75 * 60;
if (
  !Number.isInteger(requestedSeconds) ||
  requestedSeconds < 8 ||
  requestedSeconds > MAX_FIXTURE_SECONDS
)
  throw new Error("SANDBOX_FIXTURE_SECONDS must be an integer from 8 to 4500");

const SECOND_MS = 1000;
const fixtureMs = requestedSeconds * SECOND_MS;
const FINISH_TIMEOUT_MS = 120_000;
const LONG_SPEECH_INTERVAL_MS = 10_000;

test(
  "a synthetic Discord recording hands off notes and audio while the next meeting starts",
  async () => {
    const scenario = await Scenario.create();
    try {
      scenario.scriptReplies();
      const wakeups = new Map<string, FinishWakeup>();
      const secondSpeaker = {
        id: "300000000000000019",
        username: "Synthetic speaker two",
      };
      scenario.world.discord.addMember(SERVER_A.guildId, secondSpeaker);
      const worker = await scenario.startWorker({
        release: 1,
        env: {
          NOTES_FINISH_FUNCTION: "local-notes-fixture",
          RECORDING_MIX_FUNCTION: "local-audio-fixture",
        },
        onNotesWakeup: (key) => wakeups.set(key.meetingId, key),
        lifecycle: { checkpointSegmentMs: 30_000 },
      });
      const finish = worker.checkpointWorkers;
      if (!finish)
        throw new Error("Fixture checkpoint workers were not loaded");
      const { row: first } = await scenario.startRecording(SERVER_A);
      await worker.joinVoice(
        SERVER_A.guildId,
        SERVER_A.voiceChannelId,
        secondSpeaker,
      );

      const speech = spokenPcm();
      const speakers = [SERVER_A.speaker.id, secondSpeaker.id];
      const captureStart = performance.now();
      const interval = Math.min(LONG_SPEECH_INTERVAL_MS, fixtureMs / 2);
      for (
        let offset = 0, turn = 0;
        offset < fixtureMs;
        offset += interval, turn++
      ) {
        await pause(Math.max(0, captureStart + offset - performance.now()));
        await worker.speak(
          SERVER_A.guildId,
          speakers[turn % speakers.length],
          speech,
        );
      }
      await pause(Math.max(0, captureStart + fixtureMs - performance.now()));

      const firstMessage = await scenario.startMessageOf(
        SERVER_A,
        first.meetingId,
      );
      const stoppedAt = performance.now();
      await scenario.button("end_meeting", firstMessage, SERVER_A);
      await scenario.leaseGone();
      const handoffMs = performance.now() - stoppedAt;
      const { row: second } = await scenario.startRecording(SERVER_A, [
        first.meetingId,
      ]);
      const nextStartedMs = performance.now() - stoppedAt;
      const awaitingWorkers = await scenario.row(SERVER_A, first.meetingId);
      expect(awaitingWorkers.status).toBe("processing");
      expect(awaitingWorkers.notesDeliveryTiming).toBeUndefined();
      expect(awaitingWorkers.audioS3Key).toBeUndefined();
      expect(awaitingWorkers.duration).toBeGreaterThanOrEqual(requestedSeconds);
      expect(await scenario.world.rows.lease(SERVER_A.guildId)).toMatchObject({
        meetingId: second.meetingId,
      });

      const key = wakeups.get(first.meetingId);
      if (!key) throw new Error("First meeting did not dispatch a wakeup");
      await finish.finishCheckpointNotes(
        key,
        AbortSignal.timeout(FINISH_TIMEOUT_MS),
      );
      const notesMs = performance.now() - stoppedAt;
      const notes = await scenario.delivered(SERVER_A, first.meetingId);
      expect(notes).toMatchObject({
        status: "complete",
        capture: { kind: "complete" },
        processing: { transcription: "ready", notes: "generated" },
        notesDeliveryTiming: { path: "live", kind: "complete" },
        recordingJob: { state: "pending", omittedAudio: [] },
      });
      if (!notes.recordingJob || !notes.transcriptS3Key)
        throw new Error(
          "Notes worker did not save a transcript and queue audio",
        );

      await finish.finishCheckpointAudio(
        key,
        notes.recordingJob.id,
        AbortSignal.timeout(FINISH_TIMEOUT_MS),
      );
      const audioMs = performance.now() - stoppedAt;
      const finished = await scenario.row(SERVER_A, first.meetingId);
      expect(finished.recordingJob?.state).toBe("done");
      const recording = scenario.world.storage.objects.get(
        finished.audioS3Key ?? "",
      );
      expect(recording?.length ?? 0).toBeGreaterThan(0);
      expect(scenario.alarms()).toEqual([]);
      process.stdout.write(
        JSON.stringify({
          fixture: "local synthetic Discord voice; provider latency mocked",
          recordingSeconds: finished.duration,
          stopToLeaseReleaseMs: Math.round(handoffMs),
          stopToNextStartMs: Math.round(nextStartedMs),
          stopToNotesMs: Math.round(notesMs),
          stopToAudioMs: Math.round(audioMs),
          recordingBytes: recording?.length,
        }) + "\n",
      );
    } finally {
      await scenario.dispose();
    }
  },
  fixtureMs + 180_000,
);
