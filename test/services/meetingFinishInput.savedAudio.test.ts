/** @jest-environment node */
jest.mock("dotenv", () => ({ config: () => ({ parsed: {} }) }));
jest.mock("../../src/services/transcriptionService", () =>
  jest
    .requireActual("./recoveredDiscussionTranscription")
    .transcriptionServiceMock(),
);
import { config } from "../../src/services/configService";
import { loadRecoveryFinishInput } from "../../src/services/meetingFinishInput";
import type { MeetingHistory } from "../../src/types/db";
import { history } from "../fixtures/meetingHistory";
import {
  PIECE_BYTES,
  PIECE_MS,
  SAVED_TEXT,
  savedMiddlePiece,
} from "./meetingRecoveryFixtures";

const signal = () => new AbortController().signal;
beforeEach(() => {
  // The recording is built by its own worker, so the loader never mixes audio.
  jest.replaceProperty(config.storage, "recordingMixFunction", "mix");
});
afterEach(() => jest.restoreAllMocks());

async function savedAudio() {
  const f = await savedMiddlePiece();
  const { manifest } = await f.reader.read(f.claim.history.checkpoint!);
  const audio = manifest.artifacts.filter(({ kind }) => kind === "audio");
  f.read.mockClear();
  const downloads = () =>
    audio.map(
      ({ object }) =>
        f.read.mock.calls.filter(([key]) => key === object.key).length,
    );
  const retrying: MeetingHistory = {
    ...f.claim.history,
    finish: { attempts: 1, phase: "process" },
  };
  return { ...f, audio, downloads, retrying };
}

test("the first attempt downloads only the audio it transcribes", async () => {
  const f = await savedAudio();
  const input = await loadRecoveryFinishInput(
    f.claim.history,
    signal(),
    f.reader,
  );
  expect(f.downloads()).toEqual([1, 0, 1]);
  expect(input.transcript).toContain("Recovered discussion.");
  expect(input.recordingJob?.omittedAudio ?? []).toEqual([]);
});

test("the first attempt still leaves out audio that is missing", async () => {
  const f = await savedAudio();
  f.objects.delete(f.audio[1].object.key);
  const input = await loadRecoveryFinishInput(
    f.claim.history,
    signal(),
    f.reader,
  );
  expect(input.audioLoss?.missingCheckpointAudioMs).toBe(PIECE_MS);
  expect(input.recordingJob?.omittedAudio).toEqual([1]);
});

test("a retry checks every byte, so a corrupt piece costs one attempt and not the notes", async () => {
  const f = await savedAudio();
  f.objects.set(f.audio[0].object.key, Buffer.alloc(PIECE_BYTES, 9));
  await expect(
    loadRecoveryFinishInput(f.claim.history, signal(), f.reader),
  ).rejects.toThrow("Audio verification changed");
  f.read.mockClear();
  const input = await loadRecoveryFinishInput(f.retrying, signal(), f.reader);
  expect(f.downloads()[1]).toBe(1);
  expect(input.transcript).toContain(SAVED_TEXT);
  expect(input.processing.transcription).toBe("partial");
  expect(input.recordingJob?.omittedAudio).toEqual([0]);
});

test("a delivery resumed after a restart still leaves out a corrupt piece", async () => {
  const f = await savedAudio();
  f.objects.set(f.audio[0].object.key, Buffer.alloc(PIECE_BYTES, 9));
  const input = await loadRecoveryFinishInput(
    { ...f.claim.history, finish: { attempts: 0, phase: "deliver" } },
    signal(),
    f.reader,
  );
  expect(input.recordingJob?.omittedAudio).toEqual([0]);
});

test.each([
  ["size", false],
  ["checksum", true],
])("logs how long the %s check took", async (audioCheck, retry) => {
  const log = jest.spyOn(console, "info").mockImplementation(() => {});
  const f = await savedAudio();
  await loadRecoveryFinishInput(
    retry ? f.retrying : f.claim.history,
    signal(),
    f.reader,
  );
  expect(log).toHaveBeenCalledWith("Saved recording checked", {
    guildId: history.guildId,
    meetingId: history.meetingId,
    audioCheck,
    artifacts: 5,
    missing: 0,
    durationMs: expect.any(Number),
  });
});
