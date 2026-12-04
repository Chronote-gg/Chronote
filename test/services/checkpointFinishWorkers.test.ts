/** @jest-environment node */
import * as repos from "../../src/repositories/meetingFinishRepository";
import * as checkpoints from "../../src/services/recordingCheckpointService";
import * as storage from "../../src/services/storageService";
import * as finisher from "../../src/services/meetingFinish";
import { audio, notes } from "../../src/apps/finishWorkers/main";
import { makeRecordingJob } from "../../src/services/recordingJob";
import { recoveryFixture, pcmArtifact } from "./meetingRecoveryFixtures";
afterEach(() => jest.restoreAllMocks());
const context = { getRemainingTimeInMillis: () => 60_000 };
async function setup() {
  const f = await recoveryFixture("", {
    artifacts: [
      pcmArtifact("user:123", 0, Buffer.alloc(19200, 1), [
        { startOffsetMs: 40, durationMs: 100 },
      ]),
    ],
  });
  const row = f.histories.get(f.claim.history.guildId)![0];
  row.lifecycleVersion = 2;
  row.status = "processing";
  delete row.audioS3Key;
  const job = makeRecordingJob(row.checkpoint!, []);
  row.recordingJob = job;
  const repo = repos.createMockMeetingFinishRepository(f.histories, f.leases);
  jest.spyOn(repos, "getMeetingFinishRepository").mockReturnValue(repo);
  jest
    .spyOn(checkpoints, "createRecordingCheckpointService")
    .mockReturnValue(f.reader);
  const { guildId, channelId_timestamp, meetingId } = row;
  const key = { guildId, channelId_timestamp, meetingId };
  const image = {
    meetingId: { S: meetingId },
    recordingJob: { M: { id: { S: job.id }, state: { S: "pending" } } },
  };
  const event = {
    Records: [
      {
        dynamodb: {
          Keys: {
            guildId: { S: guildId },
            channelId_timestamp: { S: channelId_timestamp },
          },
          NewImage: image,
        },
      },
    ],
  };
  return { f, row, repo, key, event };
}
test("a stream notification renders verified PCM and publishes the recording once", async () => {
  const { row, event } = await setup();
  const upload = jest.spyOn(storage, "uploadVerifiedObjectToS3");
  await audio(event, context);
  expect(row.recordingJob?.state).toBe("done");
  expect(row.audioS3Key).toMatch(/renders\/.+\.mp3$/);
  expect(Buffer.byteLength(upload.mock.calls[0][1])).toBeGreaterThan(100);
  await audio(event, context);
  expect(upload).toHaveBeenCalledTimes(1);
});
test("a persistently corrupt input exhausts the recorded attempts without publishing audio", async () => {
  const { f, row, event } = await setup();
  const manifest = await f.reader.readMetadata(
    row.checkpoint!,
    new AbortController().signal,
  );
  const piece = manifest.artifacts.find((a) => a.kind === "audio")!;
  f.objects.set(piece.object.key, Buffer.from("corrupt"));
  await expect(audio(event, context)).rejects.toThrow();
  expect(row.recordingJob).toMatchObject({
    state: "pending",
    failedAttempts: 1,
  });
  await expect(audio(event, context)).rejects.toThrow();
  const terminal = jest.spyOn(console, "error").mockImplementation(() => {});
  await expect(audio(event, context)).rejects.toThrow();
  await expect(audio(event, context)).resolves.toBeUndefined();
  expect(terminal).toHaveBeenCalledWith(
    "Checkpoint recording retries exhausted",
    { meetingId: row.meetingId },
  );
  expect(row.audioS3Key).toBeUndefined();
  expect(row.recordingJob).toMatchObject({
    state: "failed",
    failedAttempts: 3,
  });
});
test("concurrent notes notifications take one claim without waiting for the audio job", async () => {
  const { row, key } = await setup();
  const finish = jest
    .spyOn(finisher, "finishMeeting")
    .mockImplementation(async () => {});
  await Promise.all([notes(key, context), notes(key, context)]);
  expect(finish).toHaveBeenCalledTimes(1);
  expect(row.recordingJob?.state).toBe("pending");
});

test("only the saved notes version can start finalization", async () => {
  const { row, key } = await setup();
  row.finishWorkerVersions = { notes: "11", renderer: "17" };
  const run = jest
    .spyOn(finisher, "finishMeeting")
    .mockResolvedValue(undefined);
  const env = jest.replaceProperty(process, "env", {
    ...process.env,
    AWS_LAMBDA_FUNCTION_VERSION: "12",
  });
  await notes(key, context);
  expect(run).not.toHaveBeenCalled();
  env.replaceValue({ ...process.env, AWS_LAMBDA_FUNCTION_VERSION: "11" });
  await notes(key, context);
  expect(run).toHaveBeenCalledTimes(1);
});

test("the stream and a different revision skip a versioned job, and duplicate direct invocations render once", async () => {
  const { row, event, key } = await setup();
  row.recordingJob = { ...row.recordingJob!, rendererVersion: "11" };
  const payload = { ...key, jobId: row.recordingJob.id };
  const upload = jest.spyOn(storage, "uploadVerifiedObjectToS3");
  const env = jest.replaceProperty(process, "env", {
    ...process.env,
    AWS_LAMBDA_FUNCTION_VERSION: "12",
  });
  await audio(event, context);
  await audio(payload, context);
  expect(upload).not.toHaveBeenCalled();
  expect(row.recordingJob.state).toBe("pending");

  env.replaceValue({ ...process.env, AWS_LAMBDA_FUNCTION_VERSION: "11" });
  await Promise.all([audio(payload, context), audio(payload, context)]);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(row.recordingJob.state).toBe("done");
  expect(
    row.audioS3Key?.endsWith("/renders/" + row.recordingJob.id + ".mp3"),
  ).toBe(true);
});
