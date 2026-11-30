import { createHash } from "node:crypto";
import { LambdaClient } from "@aws-sdk/client-lambda";
import { remoteRecordingMix } from "../../src/services/remoteRecordingMix";
import { CHECKPOINT } from "./meetingFinish.fixture";

describe("Lambda recording receipt", () => {
  afterEach(() => jest.restoreAllMocks());
  it.each(["stored", "wrong key", "function failure"])(
    "handles %s",
    async (outcome) => {
      const omitted = [1, 3];
      const selection = createHash("sha256").update("1,3").digest("hex");
      const key = `${CHECKPOINT.artifactFolder}renders/${CHECKPOINT.manifest.checksumSha256}-${selection}.mp3`;
      const send = jest
        .spyOn(LambdaClient.prototype, "send")
        .mockImplementation(async () => ({
          StatusCode: 200,
          FunctionError:
            outcome === "function failure" ? "Unhandled" : undefined,
          Payload: Buffer.from(
            JSON.stringify({
              key: outcome === "wrong key" ? "other/recording.mp3" : key,
            }),
          ),
        }));
      const signal = new AbortController().signal;
      const result = await remoteRecordingMix(
        CHECKPOINT,
        { mode: "recovery" },
        omitted,
        signal,
      );
      expect(result).toBe(outcome === "stored" ? key : undefined);
      const [command, options] = send.mock.calls[0];
      expect(options).toEqual({ abortSignal: signal });
      expect(JSON.parse(Buffer.from(command.input.Payload).toString())).toEqual(
        {
          checkpoint: CHECKPOINT,
          mode: "recovery",
          omittedAudio: omitted,
        },
      );
    },
  );
});
