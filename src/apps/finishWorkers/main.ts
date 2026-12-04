import {
  SecretsManagerClient,
  GetSecretValueCommand,
} from "@aws-sdk/client-secrets-manager";
import { z } from "zod";
const wakeup = z.object({
  guildId: z.string().min(1),
  channelId_timestamp: z.string().min(1),
  meetingId: z.string().min(1),
});
type Deadline = { getRemainingTimeInMillis(): number };
const signalFor = (context: Deadline) =>
  AbortSignal.timeout(Math.max(1, context.getRemainingTimeInMillis() - 5000));
let credentials: Promise<void> | undefined;
async function loadCredentials() {
  const client = new SecretsManagerClient({});
  const secrets = JSON.parse(process.env.FINISH_SECRET_ARNS ?? "{}") as Record<
    string,
    string
  >;
  await Promise.all(
    Object.entries(secrets).map(async ([name, SecretId]) => {
      const result = await client.send(new GetSecretValueCommand({ SecretId }));
      if (result.SecretString === undefined)
        throw new Error("Worker credential unavailable");
      process.env[name] = result.SecretString;
    }),
  );
}
export async function notes(event: unknown, context: Deadline) {
  const key = wakeup.parse(event);
  credentials ??= loadCredentials().catch((error) => {
    credentials = undefined;
    throw error;
  });
  await credentials;
  const { flushLangfuseTracing } =
    await import("../../observability/langfuseInstrumentation");
  const { flushAnalytics } = await import("../../services/analyticsService");
  const { finishCheckpointNotes } =
    await import("../../services/checkpointFinishWorkers");
  try {
    await finishCheckpointNotes(key, signalFor(context));
  } finally {
    await Promise.allSettled([flushLangfuseTracing(), flushAnalytics()]);
  }
}

const recordingWakeup = wakeup.extend({ jobId: z.string().min(1) });

const record = z.object({
  dynamodb: z.object({
    Keys: z.object({
      guildId: z.object({ S: z.string() }),
      channelId_timestamp: z.object({ S: z.string() }),
    }),
    NewImage: z.object({
      meetingId: z.object({ S: z.string() }),
      recordingJob: z.object({
        M: z.object({
          id: z.object({ S: z.string() }),
          state: z.object({ S: z.string() }),
        }),
      }),
    }),
    OldImage: z
      .object({
        recordingJob: z
          .object({ M: z.object({ id: z.object({ S: z.string() }) }) })
          .optional(),
      })
      .optional(),
  }),
});
export async function audio(event: unknown, context: Deadline) {
  const { finishCheckpointAudio } =
    await import("../../services/checkpointFinishWorkers");
  const direct = recordingWakeup.safeParse(event);
  if (direct.success) {
    const version = process.env.AWS_LAMBDA_FUNCTION_VERSION;
    if (!version || !/^[1-9]\d*$/.test(version))
      throw new Error("Direct recording wake-up requires a published version");
    await finishCheckpointAudio(
      direct.data,
      direct.data.jobId,
      signalFor(context),
      version,
    );
    return;
  }
  const { Records } = z.object({ Records: z.array(record) }).parse(event);
  for (const {
    dynamodb: { Keys, NewImage, OldImage },
  } of Records) {
    const job = NewImage.recordingJob.M;
    if (
      job.state.S !== "pending" ||
      OldImage?.recordingJob?.M.id.S === job.id.S
    )
      continue;
    await finishCheckpointAudio(
      {
        guildId: Keys.guildId.S,
        channelId_timestamp: Keys.channelId_timestamp.S,
        meetingId: NewImage.meetingId.S,
      },
      job.id.S,
      signalFor(context),
    );
  }
}
