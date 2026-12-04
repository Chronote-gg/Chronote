import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { config } from "./configService";
import type { MeetingHistory } from "../types/db";
import { LIFECYCLE } from "./lifecycleTiming";
export type FinishWakeup = Pick<
  MeetingHistory,
  "guildId" | "channelId_timestamp" | "meetingId"
>;
const client = new LambdaClient({
  region: config.storage.awsRegion,
  maxAttempts: 1,
});
export function dispatchNotesFinish(
  {
    guildId,
    channelId_timestamp,
    meetingId,
    finishWorkerVersions,
  }: FinishWakeup & Pick<MeetingHistory, "finishWorkerVersions">,
  signal?: AbortSignal,
) {
  return dispatchFinish(
    config.storage.notesFinishFunction,
    finishWorkerVersions?.notes,
    { guildId, channelId_timestamp, meetingId },
    signal,
  );
}

export function dispatchRecordingFinish(
  {
    guildId,
    channelId_timestamp,
    meetingId,
    recordingJob,
  }: FinishWakeup & Pick<MeetingHistory, "recordingJob">,
  signal?: AbortSignal,
) {
  if (!recordingJob?.rendererVersion)
    throw new Error("Recording job has no renderer version");
  return dispatchFinish(
    config.storage.recordingMixFunction,
    recordingJob.rendererVersion,
    { guildId, channelId_timestamp, meetingId, jobId: recordingJob.id },
    signal,
  );
}

async function dispatchFinish(
  functionName: string,
  version: string | undefined,
  payload: FinishWakeup & { jobId?: string },
  signal?: AbortSignal,
) {
  if (!functionName || (version !== undefined && !/^[1-9]\d*$/.test(version)))
    throw new Error("Invalid finish worker target");
  const response = await client.send(
    new InvokeCommand({
      FunctionName: functionName,
      ...(version && { Qualifier: version }),
      InvocationType: "Event",
      Payload: Buffer.from(JSON.stringify(payload)),
    }),
    {
      abortSignal: AbortSignal.any([
        AbortSignal.timeout(LIFECYCLE.closeNotesWakeupMs),
        ...(signal ? [signal] : []),
      ]),
    },
  );
  if (response.StatusCode !== 202)
    throw new Error("Finish wake-up was not accepted");
}
