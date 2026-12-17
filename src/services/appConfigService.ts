import {
  AppConfigDataClient,
  GetLatestConfigurationCommand,
  type GetLatestConfigurationCommandOutput,
  StartConfigurationSessionCommand,
} from "@aws-sdk/client-appconfigdata";
import { z } from "zod";
import { config } from "./configService";

type AppConfigCache = {
  values: Record<string, unknown>;
  nextToken?: string;
  expiresAt: number;
};

let cache: AppConfigCache | null = null;
const isTestEnv =
  process.env.NODE_ENV === "test" || Boolean(process.env.JEST_WORKER_ID);

function isAppConfigEnabled(strict?: boolean) {
  if (isTestEnv || !config.appConfig.enabled) return false;
  const { applicationId, environmentId, profileId } = config.appConfig;
  const ready = Boolean(applicationId && environmentId && profileId);
  if (!ready && strict)
    throw new Error("AppConfig identifiers are incomplete.");
  return ready;
}

async function startSession(
  client: AppConfigDataClient,
  signal?: AbortSignal,
): Promise<string> {
  const session = await client.send(
    new StartConfigurationSessionCommand({
      ApplicationIdentifier: config.appConfig.applicationId,
      EnvironmentIdentifier: config.appConfig.environmentId,
      ConfigurationProfileIdentifier: config.appConfig.profileId,
    }),
    { abortSignal: signal },
  );
  signal?.throwIfAborted();
  if (!session.InitialConfigurationToken) {
    throw new Error("AppConfig session token missing.");
  }
  return session.InitialConfigurationToken;
}

const payloadSchema = z.object({ values: z.record(z.string(), z.unknown()) });

function parseValues(raw: string) {
  try {
    return payloadSchema.parse(JSON.parse(raw)).values;
  } catch {
    throw new Error("Invalid AppConfig payload");
  }
}

function cacheFromPoll(
  response: GetLatestConfigurationCommandOutput,
  previous: Record<string, unknown> | undefined,
  now: number,
): AppConfigCache {
  const decoded = Buffer.from(response.Configuration ?? [])
    .toString("utf-8")
    .trim();
  // An empty response confirms the previous version only within its original session.
  const values = decoded ? parseValues(decoded) : previous;
  if (!values) throw new Error("AppConfig returned no initial configuration");
  const pollSeconds =
    response.NextPollIntervalInSeconds ??
    Math.ceil(config.appConfig.cacheTtlMs / 1000);
  return {
    values,
    nextToken: response.NextPollConfigurationToken,
    expiresAt: now + pollSeconds * 1000,
  };
}

async function pollValues(now: number, signal?: AbortSignal) {
  const client = new AppConfigDataClient({ region: config.storage.awsRegion });
  const prior = cache;
  const token = prior?.nextToken;
  // A poll token is single-use, including when the response is malformed or the request fails.
  if (prior) prior.nextToken = undefined;
  const requestToken = token ?? (await startSession(client, signal));
  const response = await client.send(
    new GetLatestConfigurationCommand({
      ConfigurationToken: requestToken,
    }),
    { abortSignal: signal },
  );
  signal?.throwIfAborted();
  const next = cacheFromPoll(response, token ? prior?.values : undefined, now);
  if (cache === prior) cache = next;
  return cache?.values ?? next.values;
}

export async function getGlobalConfigValues(
  options: { signal?: AbortSignal; strict?: boolean } = {},
): Promise<Record<string, unknown>> {
  options.signal?.throwIfAborted();
  if (config.mock.enabled && process.env.PW_VISUAL === "true") {
    // Visual regression snapshots are meant to reflect the production-like
    // global defaults we typically keep enabled, without requiring AppConfig
    // credentials in CI.
    return {
      "transcription.premium.enabled": true,
      "transcription.premium.cleanup.enabled": true,
    };
  }

  if (!isAppConfigEnabled(options.strict)) return {};

  const now = Date.now();
  if (cache && cache.expiresAt > now) {
    return cache.values;
  }

  try {
    return await pollValues(now, options.signal);
  } catch (error) {
    if (options.strict || options.signal?.aborted) throw error;
    console.warn("AppConfig fetch failed, using cached values:", error);
    return cache?.values ?? {};
  }
}

export function resetAppConfigCache() {
  cache = null;
}
