import type { PersonalMediaUploadJobRecord } from "../types/db";
import { PERSONAL_MEDIA_UPLOAD_MAX_PROCESSING_ATTEMPTS } from "../constants";

const processingSignals = new WeakMap<
  PersonalMediaUploadJobRecord,
  AbortSignal
>();

// Keep progress scoped to this attempt and cancellation out of the stored job.
export function startPersonalUploadAttempt(
  job: PersonalMediaUploadJobRecord,
  signal?: AbortSignal,
) {
  const attempt = { ...job };
  if (signal) processingSignals.set(attempt, signal);
  return attempt;
}

export const personalUploadSignal = (job: PersonalMediaUploadJobRecord) =>
  processingSignals.get(job);

export const assertPersonalProcessingActive = (
  job: PersonalMediaUploadJobRecord,
) => personalUploadSignal(job)?.throwIfAborted();

export const acceptsPartialTranscription = (
  job: PersonalMediaUploadJobRecord,
) => (job.attempts ?? 1) >= PERSONAL_MEDIA_UPLOAD_MAX_PROCESSING_ATTEMPTS;

export function personalArtifactPrefix(
  job: PersonalMediaUploadJobRecord,
): string {
  const attempt = job.artifactAttempts?.[String(job.attempts)];
  if (!attempt) throw new Error("Personal artifact attempt is not registered");
  return attempt.prefix;
}

export const buildProviderFailureObservation = (error: unknown) => {
  if (!error || typeof error !== "object") return {};
  const providerError = error as {
    name?: unknown;
    code?: unknown;
    status?: unknown;
  };
  return {
    errorClass:
      typeof providerError.name === "string"
        ? providerError.name.slice(0, 80)
        : undefined,
    code:
      typeof providerError.code === "number" ? providerError.code : undefined,
    status:
      typeof providerError.status === "number"
        ? providerError.status
        : undefined,
  };
};
