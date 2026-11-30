import { createHash } from "node:crypto";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import type { RecordingCheckpoint } from "../types/recordingCheckpoint";
import { config } from "./configService";

const client = new LambdaClient({
  region: config.storage.awsRegion,
  maxAttempts: 1,
  requestHandler: { requestTimeout: 910_000 },
});
export async function remoteRecordingMix(
  checkpoint: RecordingCheckpoint,
  selection: { mode: "live"; endedAt: string } | { mode: "recovery" },
  omittedAudio: number[],
  signal: AbortSignal,
): Promise<string | undefined> {
  try {
    const response = await client.send(
      new InvokeCommand({
        FunctionName: config.storage.recordingMixFunction,
        Payload: Buffer.from(
          JSON.stringify({ checkpoint, ...selection, omittedAudio }),
        ),
      }),
      { abortSignal: signal },
    );
    signal.throwIfAborted();
    const digest = createHash("sha256")
      .update(omittedAudio.join(","))
      .digest("hex");
    const key = `${checkpoint.artifactFolder}renders/${checkpoint.manifest.checksumSha256}-${digest}.mp3`;
    if (
      response.FunctionError ||
      response.StatusCode !== 200 ||
      !response.Payload ||
      JSON.parse(Buffer.from(response.Payload).toString("utf8")).key !== key
    )
      throw new Error("Unconfirmed remote mix");
    return key;
  } catch {
    if (!signal.aborted) console.warn("Remote recording mix was not confirmed");
    return undefined;
  }
}
