import { openAsBlob } from "node:fs";
import { startObservation } from "@langfuse/tracing";
import { z } from "zod";
import { CONFIG_KEYS } from "../config/keys";
import { LANGFUSE_AUDIO_SECONDS_USAGE_KEY } from "../observability/langfuseUsageDetails";
import { config } from "./configService";
import { isLangfuseTracingEnabled } from "./langfuseClient";
import {
  resolveBooleanValue,
  resolveConfigValue,
} from "./unifiedConfigService";

export type DiarizedWord = {
  text: string;
  startSeconds: number;
  endSeconds: number;
  speaker?: number;
};
export type DiarizedTurn = {
  speakerIndex: number;
  startSeconds: number;
  text: string;
};
export type DiarizationResult = {
  words: DiarizedWord[];
  requestId: string;
  audioSeconds: number;
  diarizerArch?: string;
};

// Four minutes stays under Node's built-in 300 second fetch limit; the slowest
// measured response for a source near the two hour cap was 19 seconds.
export const DEEPGRAM_REQUEST_TIMEOUT_MS = 240_000;
export const TURN_PAUSE_SPLIT_SECONDS = 2;
export const TURN_MAX_SECONDS = 60;

export const DEEPGRAM_MODEL = "nova-3";
const DEEPGRAM_LISTEN_URL = "https://api.deepgram.com/v1/listen";
// The legacy `diarize` flag is never sent: `diarize_model` selects the current
// diarizer, and mip_opt_out keeps recordings out of Deepgram's model training.
const DEEPGRAM_QUERY = {
  model: DEEPGRAM_MODEL,
  diarize_model: "latest",
  language: "multi",
  smart_format: "true",
  mip_opt_out: "true",
};
const TERMINAL_STATUSES = new Set([400, 401, 402, 403]);
export const MILLIS_PER_SECOND = 1000;

export class DeepgramRequestError extends Error {
  override readonly name = "DeepgramRequestError";
  readonly providerStatus?: number;
  readonly terminal: boolean;

  constructor(options: { providerStatus?: number; cause?: unknown }) {
    super("Deepgram diarization request failed", { cause: options.cause });
    this.providerStatus = options.providerStatus;
    this.terminal =
      options.providerStatus !== undefined &&
      TERMINAL_STATUSES.has(options.providerStatus);
  }
}

/**
 * Words with no labels at all mean the diarizer did not run, and every remote
 * voice would collapse into one confidently wrong "Speaker 1". One recording's
 * audio cannot cause that, so it is reported as a provider fault.
 */
export class MissingSpeakerLabelsError extends Error {
  override readonly name = "MissingSpeakerLabelsError";

  constructor() {
    super("Diarization result has no speaker labels");
  }
}

const deepgramResponseSchema = z.object({
  metadata: z.object({
    request_id: z.string(),
    duration: z.number(),
    diarize_info: z.object({ arch: z.string().optional() }).optional(),
  }),
  results: z.object({
    channels: z
      .array(
        z.object({
          alternatives: z
            .array(
              z.object({
                words: z.array(
                  z.object({
                    word: z.string(),
                    punctuated_word: z.string().optional(),
                    start: z.number(),
                    end: z.number(),
                    speaker: z.number().optional(),
                  }),
                ),
              }),
            )
            .nonempty(),
        }),
      )
      .nonempty(),
  }),
});

export async function isDesktopDiarizationEnabled(): Promise<boolean> {
  if (!config.deepgram.apiKey) return false;
  return (
    (await resolveConfigValue(
      {},
      CONFIG_KEYS.transcription.diarizationEnabled,
      resolveBooleanValue,
    )) ?? false
  );
}

async function fetchDiarization(input: {
  audioPath: string;
  signal?: AbortSignal;
  fetchImpl: typeof fetch;
}): Promise<DiarizationResult> {
  const timeout = AbortSignal.timeout(DEEPGRAM_REQUEST_TIMEOUT_MS);
  // Opened outside the try so a local file error is not blamed on Deepgram.
  const audio = await openAsBlob(input.audioPath);
  let body: unknown;
  try {
    const response = await input.fetchImpl(
      `${DEEPGRAM_LISTEN_URL}?${new URLSearchParams(DEEPGRAM_QUERY)}`,
      {
        method: "POST",
        headers: {
          Authorization: `Token ${config.deepgram.apiKey}`,
          "Content-Type": "audio/mpeg",
        },
        body: audio,
        signal: input.signal
          ? AbortSignal.any([input.signal, timeout])
          : timeout,
      },
    );
    if (!response.ok) {
      // The body is discarded unread so provider error text never reaches logs.
      await response.body?.cancel();
      throw new DeepgramRequestError({ providerStatus: response.status });
    }
    body = await response.json();
  } catch (error) {
    if (error instanceof DeepgramRequestError || input.signal?.aborted) {
      throw error;
    }
    throw new DeepgramRequestError({ cause: error });
  }
  const parsed = deepgramResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new DeepgramRequestError({ cause: parsed.error });
  }
  const { metadata, results } = parsed.data;
  const words = results.channels[0].alternatives[0].words;
  if (words.length > 0 && words.every((w) => w.speaker === undefined)) {
    throw new DeepgramRequestError({ cause: new MissingSpeakerLabelsError() });
  }
  return {
    words: words.map((w) => ({
      text: w.punctuated_word ?? w.word,
      startSeconds: w.start,
      endSeconds: w.end,
      speaker: w.speaker,
    })),
    requestId: metadata.request_id,
    audioSeconds: metadata.duration,
    diarizerArch: metadata.diarize_info?.arch,
  };
}

export async function requestDiarization(input: {
  audioPath: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<DiarizationResult> {
  const observation = isLangfuseTracingEnabled()
    ? startObservation(
        "personal-upload-diarization",
        {
          model: DEEPGRAM_MODEL,
          metadata: {
            diarizeModel: DEEPGRAM_QUERY.diarize_model,
            language: DEEPGRAM_QUERY.language,
          },
        },
        { asType: "generation" },
      )
    : undefined;
  try {
    const result = await fetchDiarization({
      ...input,
      fetchImpl: input.fetchImpl ?? fetch,
    });
    observation?.update({
      usageDetails: { [LANGFUSE_AUDIO_SECONDS_USAGE_KEY]: result.audioSeconds },
      metadata: {
        requestId: result.requestId,
        diarizerArch: result.diarizerArch,
        speakerCount: new Set(
          result.words.flatMap((w) =>
            w.speaker === undefined ? [] : [w.speaker],
          ),
        ).size,
      },
    });
    return result;
  } catch (error) {
    observation?.update({
      level: "ERROR",
      statusMessage: "Diarization request failed",
    });
    throw error;
  } finally {
    observation?.end();
  }
}

/**
 * A word without a speaker inherits the previous word's speaker, and leading
 * unlabelled words take the first labelled speaker, so a missing label never
 * opens a turn of its own.
 */
function resolveSpeakers(words: DiarizedWord[]): number[] {
  let current = words.find((w) => w.speaker !== undefined)?.speaker ?? 0;
  return words.map((w) => (current = w.speaker ?? current));
}

export function buildSpeakerTurns(words: DiarizedWord[]): DiarizedTurn[] {
  const speakers = resolveSpeakers(words);
  const speakerIndexes = new Map<number, number>();
  const turns: DiarizedTurn[] = [];
  words.forEach((w, i) => {
    const speaker = speakers[i];
    const current = turns.at(-1);
    const continuesTurn =
      current !== undefined &&
      speaker === speakers[i - 1] &&
      w.startSeconds - words[i - 1].endSeconds < TURN_PAUSE_SPLIT_SECONDS &&
      w.endSeconds - current.startSeconds <= TURN_MAX_SECONDS;
    if (continuesTurn) {
      current.text += ` ${w.text}`;
      return;
    }
    const speakerIndex = speakerIndexes.get(speaker) ?? speakerIndexes.size + 1;
    speakerIndexes.set(speaker, speakerIndex);
    turns.push({ speakerIndex, startSeconds: w.startSeconds, text: w.text });
  });
  return turns;
}

export function mapOffsetToWallClock(input: {
  offsetSeconds: number;
  boundaries: number[];
  segmentStartedAt: string[];
  fallbackStartedAt: string;
}): string {
  const startTimes = input.segmentStartedAt.map((s) => Date.parse(s));
  const toIso = (anchorMillis: number, offsetSeconds: number) =>
    new Date(
      anchorMillis + Math.round(offsetSeconds * MILLIS_PER_SECOND),
    ).toISOString();
  // Crash-recovered recordings can repeat, reorder or garble segment start
  // times, which then cannot anchor a segment, so the whole offset is measured
  // from the first usable start time instead. The provider call is already
  // paid for by now, so a bad timestamp must never throw.
  const ordered = startTimes.every(
    (t, i) => Number.isFinite(t) && (i === 0 || t > startTimes[i - 1]),
  );
  if (ordered && startTimes.length > 0) {
    const segment = Math.max(
      0,
      input.boundaries.findLastIndex((b) => b <= input.offsetSeconds),
    );
    return toIso(
      startTimes[segment],
      input.offsetSeconds - input.boundaries[segment],
    );
  }
  const anchor =
    startTimes.find(Number.isFinite) ?? Date.parse(input.fallbackStartedAt);
  return toIso(anchor, input.offsetSeconds);
}
