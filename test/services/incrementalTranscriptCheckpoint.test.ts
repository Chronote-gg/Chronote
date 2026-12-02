/** @jest-environment node */
import { fixture } from "../helpers/recordingContentFixture";
import { readTestTranscript } from "../fixtures/settledTranscriptCheckpoints";
import {
  checkpointCompletedTranscription,
  startRecordingContentCheckpoint,
} from "../../src/services/recordingContentService";
import { completedTranscriptionSchema } from "../../src/types/recordingContent";

test("each accepted delta carries only newly settled evidence, including across a refused enqueue", async () => {
  const { meeting, artifacts } = await fixture();
  startRecordingContentCheckpoint(meeting);
  await meeting.recordingContentTask;
  const makeFile = (timestamp: number, transcript: string) => ({
    userId: "speaker",
    timestamp,
    transcript,
    processing: false,
    audioOnlyProcessing: false,
  });
  const first = makeFile(2000, "First settled snippet");
  const second = makeFile(3000, "Second settled snippet");
  const third = makeFile(4000, "Third settled snippet");
  const capture = meeting.recordingCapture!;
  const queueContent = capture.queueContent.bind(capture);
  let refuseDelta = false;
  capture.queueContent = (item) =>
    item.kind === "transcription_delta" && refuseDelta
      ? false
      : queueContent(item);

  meeting.audioData.audioFiles.push(first);
  checkpointCompletedTranscription(meeting, undefined, [first]);
  refuseDelta = true;
  meeting.audioData.audioFiles.push(second);
  checkpointCompletedTranscription(meeting, undefined, [second]);
  refuseDelta = false;
  meeting.audioData.audioFiles.push(third);
  checkpointCompletedTranscription(meeting, undefined, [third]);
  checkpointCompletedTranscription(meeting);

  const batches = artifacts
    .filter(({ kind }) => kind === "transcription_delta")
    .map(({ bytes }) =>
      completedTranscriptionSchema.parse(
        JSON.parse(Buffer.from(bytes).toString()),
      ),
    );
  expect(batches.map(({ entries }) => entries.map(({ text }) => text))).toEqual(
    [[first.transcript], [second.transcript, third.transcript]],
  );
  expect(
    (await readTestTranscript(artifacts)).entries.map(({ text }) => text),
  ).toEqual([first.transcript, second.transcript, third.transcript]);
});
