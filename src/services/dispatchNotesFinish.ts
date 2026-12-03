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
export async function dispatchNotesFinish(
  { guildId, channelId_timestamp, meetingId }: FinishWakeup,
  signal?: AbortSignal,
) {
  const response = await client.send(
    new InvokeCommand({
      FunctionName: config.storage.notesFinishFunction,
      InvocationType: "Event",
      Payload: Buffer.from(
        JSON.stringify({ guildId, channelId_timestamp, meetingId }),
      ),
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
