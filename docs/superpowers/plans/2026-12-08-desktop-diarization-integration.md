# Desktop Diarization Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** For a Chronote Desktop recording, send the system audio source to
Deepgram once and store its transcript as anonymous "Speaker N" turns, behind a
default-off global flag, falling back to today's transcript on any failure.

**Architecture:** The personal upload worker (ECS only) already downloads and
normalizes every segment of a source. When the flag is on, the `system_output`
source skips per-segment OpenAI transcription: the original segment files are
joined in a single encode, sent to Deepgram in one synchronous request, and the
returned words are grouped into speaker turns mapped back to wall-clock time. A
checkpoint object in S3 makes retries free. Everything downstream reads the
same `TranscriptSegment` shape it reads today.

**Tech Stack:** TypeScript on Node 24, global `fetch` with zod parsing (no new
dependency), fluent-ffmpeg, Jest, Terraform, Docusaurus.

**Spec:** `docs/superpowers/specs/2026-11-27-desktop-diarization-design.md`.
Read its two dated sections first ("Revision 2026-12-08" and "Pre-integration
check result"); they override the older text, and the older line numbers are
stale. Facts in this plan were re-read from `master` at `d03bbf6b`.

## Global Constraints

- One pull request. The owner merges; agents never merge, deploy, apply
  Terraform, set secret values or flip the production flag.
- Work in a worktree created with `scripts/new-worktree.ps1 -Branch desktop-diarization`.
- The flag `transcription.diarization.enabled` defaults to `false`. With it
  off, or with no Deepgram key, behaviour is byte-for-byte today's.
- Only `source.kind === "system_output"` is diarized. `owner_mic`, web uploads
  and the legacy whole-file source branch are untouched.
- Every Deepgram request sends `model=nova-3`, `diarize_model=latest`,
  `language=multi`, `smart_format=true`, `mip_opt_out=true`, and never
  `diarize`.
- No log line from new code may contain any term the OpenAI alarm filter
  matches: `insufficient_quota`, `no credits remaining`,
  `exceeded your current quota`, `RateLimitError`, `status: 429`. Log the HTTP
  status under the field name `providerStatus`. Do not reuse
  `buildProviderFailureObservation`, which prints `status`.
- No transcript text, speaker names or audio in logs, traces or analytics. No
  new PostHog event.
- No DynamoDB schema change and no new `TranscriptSegment` field.
- Do not add `@deepgram/sdk`, `undici` or any other dependency.
- Do not add the Deepgram secret to `production-deployment.tf`,
  `sandbox-deployment.tf`, `production-introduction.tf` or the deploy
  preflight lists. Those cover required secrets only.
- This is a public repository: no real user data in code, tests, docs, commit
  messages or the PR description.
- No em dashes in copy, docs or comments. GitHub prose starts with `[AGENT]`.
- Commit when a task says to. Never bypass hooks.

## Review Focus

1. A crash-recovered recording, where every segment of a source carries the
   same `startedAt`. Turn times must come from the offset since the first
   segment, not collapse onto one timestamp. Test in Task 2.
2. A word Deepgram returns with no `speaker` field. It must join the current
   turn, not crash or create a speaker named "undefined". Test in Task 2.
3. A silent system source: Deepgram returns zero words. The source contributes
   no transcript segments, its segments are still marked processed, the job
   completes, and nothing is logged as a failure. Test in Task 3.
4. The checkpoint write fails (`uploadObjectToS3` returns `undefined`). The
   attempt must fail so the retry does not silently pay again without ever
   saving. Test in Task 3.
5. The job is aborted (claim lost) while the Deepgram request is in flight.
   The abort must propagate and must not be logged as
   `DeepgramDiarizationFailed` or trigger the per-segment fallback. Test in
   Task 3.

---

## File Structure

| File                                                                                                               | Responsibility                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/services/deepgramDiarizationService.ts` (new)                                                                 | The Deepgram request, response schema, error type, turn building, time mapping, the enabled check, the Langfuse observation                                 |
| `src/services/personalRecordingDiarizedSource.ts` (new)                                                            | Orchestrates one diarized source: provider input, checkpoint, segments, segment status. Takes the processing service's private helpers as a `deps` argument |
| `src/services/personalMediaUploadProcessingService.ts` (modify)                                                    | Chooses the diarized branch or the existing one; threads the roster flag to notes                                                                           |
| `src/config/keys.ts`, `src/config/registry.ts`, `src/services/configService.ts` (modify)                           | The flag and the optional key                                                                                                                               |
| `src/testSupport/personalMediaUploadFixtures.ts` (modify)                                                          | `buildSegment` gains a source parameter                                                                                                                     |
| `_infra/secrets.tf`, `_infra/main.tf`, `_infra/alerts-deepgram.tf` (new), `_infra/tests/alert-delivery.tftest.hcl` | Secret, gated container secret, alarm                                                                                                                       |
| `apps/docs-site/docs/legal/privacy.md`, `whats-new/index.md`, `features/feature-overview.md`                       | Public notice and docs                                                                                                                                      |
| `docs/adr-20261208-desktop-diarization-deepgram.md` (new) and internal docs                                        | Decision record and accuracy updates                                                                                                                        |

The orchestration lives in its own file because
`personalMediaUploadProcessingService.ts` is already about 1,450 lines and the
quality ratchet compares file size against `master`. That file should grow by
roughly 30 lines, not 150.

---

### Task 1: Flag and optional key

**Files:**

- Modify: `src/config/keys.ts` (the `transcription` block), `src/config/registry.ts`, `src/services/configService.ts`, `docs/feature-toggles.md`
- Test: `test/services/desktopDiarizationFlag.test.ts` (new)

**Interfaces:**

- Produces:
  - `CONFIG_KEYS.transcription.diarizationEnabled === "transcription.diarization.enabled"`
  - `config.deepgram.apiKey: string` (empty when unset)
  - `isDesktopDiarizationEnabled(): Promise<boolean>` exported from
    `src/services/deepgramDiarizationService.ts`

- [ ] **Step 1: Write the failing tests**

```ts
jest.mock("../../src/services/unifiedConfigService", () => ({
  resolveConfigValue: jest.fn(),
  resolveBooleanValue: jest.fn(),
}));
jest.mock("../../src/services/configService", () => ({
  config: { deepgram: { apiKey: "key" } },
}));

test("reads the global flag with an empty context", async () => {
  mockResolveConfigValue.mockResolvedValue(true);
  await expect(isDesktopDiarizationEnabled()).resolves.toBe(true);
  expect(mockResolveConfigValue).toHaveBeenCalledWith(
    {},
    "transcription.diarization.enabled",
    expect.any(Function),
  );
});

test("an unresolved flag means off", async () => {
  mockResolveConfigValue.mockResolvedValue(undefined);
  await expect(isDesktopDiarizationEnabled()).resolves.toBe(false);
});

test("no API key means off, without reading the flag", async () => {
  mockConfig.deepgram.apiKey = "";
  await expect(isDesktopDiarizationEnabled()).resolves.toBe(false);
  expect(mockResolveConfigValue).not.toHaveBeenCalled();
});

test("the registry entry is global, superadmin, default off and ungated", () => {
  const entry = getConfigEntry("transcription.diarization.enabled");
  expect(entry?.defaultValue).toBe(false);
  expect(Object.keys(entry?.scopes ?? {})).toEqual(["global"]);
  expect(entry?.requiresExperimentalTag).toBeUndefined();
  expect(entry?.minTier).toBeUndefined();
});
```

The last test imports the real registry; put it in a second file or use
`jest.requireActual` so the mocks above do not interfere.

- [ ] **Step 2: Run and confirm they fail**

Run: `yarn jest test/services/desktopDiarizationFlag.test.ts`
Expected: FAIL, `isDesktopDiarizationEnabled` not found.

- [ ] **Step 3: Implement**

Registry entry, copied from the `meetings.processingRetry.enabled` entry
(`src/config/registry.ts`, the only other global-only superadmin toggle):

```ts
{
  key: CONFIG_KEYS.transcription.diarizationEnabled,
  label: "Desktop speaker separation",
  description:
    "Send the system audio of Chronote Desktop recordings to Deepgram to separate remote speakers. Keep this off until the privacy notice has been published.",
  category: "Transcription",
  group: "Experimental",
  valueType: "boolean",
  defaultValue: false,
  scopes: { global: scope(true, true, "superadmin", "toggle") },
  ui: { type: "toggle" },
},
```

`configService`, next to `notion`: `readonly deepgram = { apiKey: process.env.DEEPGRAM_API_KEY || "" };`.
Add nothing to `validateConfig`.

`isDesktopDiarizationEnabled` returns false when `config.deepgram.apiKey` is
empty, otherwise
`(await resolveConfigValue({}, CONFIG_KEYS.transcription.diarizationEnabled, resolveBooleanValue)) ?? false`.
`resolveConfigValue` never throws.

Add a row to the "Experimental and evaluation toggles" table in
`docs/feature-toggles.md`:
`transcription.diarization.enabled`, default `false`, scope `global`.

- [ ] **Step 4: Run and confirm they pass**

Run: `yarn jest test/services/desktopDiarizationFlag.test.ts`
Expected: PASS.

- [ ] **Step 5: Check the admin config visual baseline**

Run: `yarn test:visual`
The admin config page renders from the registry. If
`admin-config-viewport` differs, review the image and update it with
`yarn test:visual:update`.

- [ ] **Step 6: Commit**

`git commit -m "Add the desktop diarization flag and optional Deepgram key"`

---

### Task 2: Deepgram request, turns and time mapping

**Files:**

- Modify: `src/services/deepgramDiarizationService.ts`
- Test: `src/services/__tests__/deepgramDiarizationService.test.ts` (new)

**Interfaces:**

- Produces:

```ts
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

export class DeepgramRequestError extends Error {
  readonly providerStatus?: number; // absent for network errors and timeouts
  readonly terminal: boolean; // true for 400, 401, 402 and 403
}

export const DEEPGRAM_REQUEST_TIMEOUT_MS = 240_000;
export const TURN_PAUSE_SPLIT_SECONDS = 2;
export const TURN_MAX_SECONDS = 60;

export function requestDiarization(input: {
  audioPath: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<DiarizationResult>;

export function buildSpeakerTurns(words: DiarizedWord[]): DiarizedTurn[];

export function mapOffsetToWallClock(input: {
  offsetSeconds: number;
  boundaries: number[]; // start offset of each segment in the joined audio
  segmentStartedAt: string[]; // same order and length as boundaries
}): string; // toISOString()
```

Decisions the signatures do not show:

- **Request.** `POST https://api.deepgram.com/v1/listen` with the query in
  Global Constraints, headers `Authorization: Token <key>` and
  `Content-Type: audio/mpeg`, the file as the body, and
  `signal: AbortSignal.any([signal, AbortSignal.timeout(DEEPGRAM_REQUEST_TIMEOUT_MS)])`
  (just the timeout when `signal` is undefined). Four minutes is safely under
  Node's built-in 300 second fetch limit, and the slowest measured response
  for a source near the 2 h cap was 19 seconds.
- **Errors.** A non-2xx status throws `DeepgramRequestError` with
  `providerStatus` set. A network error or a timeout throws it with
  `terminal: false`. An abort caused by the caller's `signal` rethrows the
  abort unchanged. A 2xx body that fails the zod schema throws with
  `terminal: false`.
- **Words.** Read `results.channels[0].alternatives[0].words[]`; use
  `punctuated_word` when present, else `word`. `speaker` is optional in the
  schema. `requestId` is `metadata.request_id`, `audioSeconds` is
  `metadata.duration`, `diarizerArch` is `metadata.diarize_info?.arch`.
- **Turns.** A new turn starts when the speaker changes, when the gap since
  the previous word's end is at least `TURN_PAUSE_SPLIT_SECONDS`, or when the
  current turn would run past `TURN_MAX_SECONDS`. A word with no speaker joins
  the current turn (speaker 1 if it is the first word). `speakerIndex` is
  1-based by order of first appearance, not Deepgram's number. The pause and
  length splits exist so one person talking for ten minutes does not become a
  single timeline event; today's transcript breaks every 60 seconds.
- **Time mapping.** Find the last boundary at or before the offset. When the
  `segmentStartedAt` values are strictly increasing, the result is that
  segment's `startedAt` plus the offset inside it. Otherwise (a crash-recovered
  recording) it is the first segment's `startedAt` plus the whole offset.
- **Tracing.** `requestDiarization` opens a Langfuse observation with
  `startObservation("personal-upload-diarization", { model: "nova-3", metadata }, { asType: "generation" })`
  when `isLangfuseTracingEnabled()`, following
  `src/services/searchEmbeddingService.ts`. On success it records
  `usageDetails: { [LANGFUSE_AUDIO_SECONDS_USAGE_KEY]: audioSeconds }` and
  metadata `{ requestId, diarizerArch, speakerCount }`. On failure it sets
  `level: "ERROR"`. It always calls `end()`. No audio and no text.

- [ ] **Step 1: Write the failing tests**

```ts
const word = (
  text: string,
  start: number,
  end: number,
  speaker?: number,
): DiarizedWord => ({ text, startSeconds: start, endSeconds: end, speaker });

test("a speaker change starts a turn, numbered by first appearance", () => {
  const turns = buildSpeakerTurns([
    word("hi", 0, 0.2, 7),
    word("all", 0.3, 0.5, 7),
    word("hey", 0.6, 0.8, 2),
    word("ok", 0.9, 1, 7),
  ]);
  expect(turns).toEqual([
    { speakerIndex: 1, startSeconds: 0, text: "hi all" },
    { speakerIndex: 2, startSeconds: 0.6, text: "hey" },
    { speakerIndex: 1, startSeconds: 0.9, text: "ok" },
  ]);
});

test("a two second pause splits a turn by the same speaker", () => {
  const turns = buildSpeakerTurns([
    word("one", 0, 0.5, 0),
    word("two", 2.5, 3, 0),
  ]);
  expect(turns.map((t) => t.text)).toEqual(["one", "two"]);
  expect(turns.every((t) => t.speakerIndex === 1)).toBe(true);
});

test("a turn longer than sixty seconds is split", () => {
  const words = Array.from({ length: 80 }, (_, i) =>
    word(`w${i}`, i, i + 0.9, 0),
  );
  const turns = buildSpeakerTurns(words);
  expect(turns).toHaveLength(2);
  expect(turns[1].startSeconds).toBe(60);
});

test("a word with no speaker joins the current turn", () => {
  // Review Focus 2
  const turns = buildSpeakerTurns([
    word("uh", 0, 0.2),
    word("hello", 0.3, 0.6, 4),
    word("there", 0.7, 1),
  ]);
  expect(turns).toEqual([
    { speakerIndex: 1, startSeconds: 0, text: "uh hello there" },
  ]);
});

test("no words gives no turns", () =>
  expect(buildSpeakerTurns([])).toEqual([]));

test("an offset maps to its segment's wall-clock start", () => {
  expect(
    mapOffsetToWallClock({
      offsetSeconds: 61.5,
      boundaries: [0, 60],
      segmentStartedAt: [
        "2026-01-06T18:00:00.000Z",
        "2026-01-06T18:01:03.000Z",
      ],
    }),
  ).toBe("2026-01-06T18:01:04.500Z");
});

test("identical segment start times fall back to the offset from the first", () => {
  // Review Focus 1
  expect(
    mapOffsetToWallClock({
      offsetSeconds: 61.5,
      boundaries: [0, 60],
      segmentStartedAt: [
        "2026-01-06T18:00:00.000Z",
        "2026-01-06T18:00:00.000Z",
      ],
    }),
  ).toBe("2026-01-06T18:01:01.500Z");
});

test("the request is private, diarized and never uses the deprecated flag", async () => {
  const fetchImpl = jest.fn(async () => jsonResponse(DEEPGRAM_OK));
  await requestDiarization({ audioPath, fetchImpl });
  const url = new URL(String(fetchImpl.mock.calls[0][0]));
  expect(url.origin + url.pathname).toBe("https://api.deepgram.com/v1/listen");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    model: "nova-3",
    diarize_model: "latest",
    language: "multi",
    smart_format: "true",
    mip_opt_out: "true",
  });
  expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe(
    "Token test-key",
  );
});

test("a response parses to words, request id and duration", async () => {
  const result = await requestDiarization({
    audioPath,
    fetchImpl: async () => jsonResponse(DEEPGRAM_OK),
  });
  expect(result.words[0]).toEqual({
    text: "Hello,",
    startSeconds: 0.08,
    endSeconds: 0.32,
    speaker: 0,
  });
  expect(result).toMatchObject({
    requestId: "req-1",
    audioSeconds: 12.5,
    diarizerArch: "v2",
  });
});

test.each([
  [400, true],
  [401, true],
  [402, true],
  [403, true],
  [429, false],
  [500, false],
  [504, false],
])("status %i is terminal=%s", async (status, terminal) => {
  await expect(
    requestDiarization({
      audioPath,
      fetchImpl: async () => new Response("no", { status }),
    }),
  ).rejects.toMatchObject({
    name: "DeepgramRequestError",
    providerStatus: status,
    terminal,
  });
});

test("a malformed body is a transient error", async () => {
  await expect(
    requestDiarization({
      audioPath,
      fetchImpl: async () => jsonResponse({ results: {} }),
    }),
  ).rejects.toMatchObject({ name: "DeepgramRequestError", terminal: false });
});

test("a caller abort is rethrown as an abort, not a provider error", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    requestDiarization({
      audioPath,
      signal: controller.signal,
      fetchImpl: realFetchThatHonoursSignal,
    }),
  ).rejects.not.toBeInstanceOf(DeepgramRequestError);
});

test("the trace carries audio seconds and no words", async () => {
  await requestDiarization({
    audioPath,
    fetchImpl: async () => jsonResponse(DEEPGRAM_OK),
  });
  expect(mockUpdate).toHaveBeenCalledWith(
    expect.objectContaining({ usageDetails: { input_audio_seconds: 12.5 } }),
  );
  expect(
    JSON.stringify([mockStartObservation.mock.calls, mockUpdate.mock.calls]),
  ).not.toContain("Hello");
});
```

`DEEPGRAM_OK` is a hand-written fixture with two speakers and six words.
Mock `../configService` with `deepgram.apiKey: "test-key"`, and mock
`@langfuse/tracing` and `../langfuseClient` as
`src/services/__tests__/searchEmbeddingService.test.ts` does. `audioPath` is a
small temp file.

- [ ] **Step 2: Run and confirm they fail**

Run: `yarn jest src/services/__tests__/deepgramDiarizationService.test.ts`
Expected: FAIL, exports not found.

- [ ] **Step 3: Implement the service**
- [ ] **Step 4: Run and confirm they pass**

Expected: PASS, 18 tests (the `test.each` counts as 7).

- [ ] **Step 5: Commit**

`git commit -m "Add the Deepgram diarization client, turn builder and time mapping"`

---

### Task 3: Diarize the system source, with checkpoint and fallback

**Files:**

- Create: `src/services/personalRecordingDiarizedSource.ts`
- Modify: `src/services/personalMediaUploadProcessingService.ts` (in and around `processPersonalRecordingSegmentSource`), `src/testSupport/personalMediaUploadFixtures.ts`
- Test: `src/services/__tests__/personalMediaUploadProcessingService.test.ts` (extend)

**Interfaces:**

- Consumes: everything Task 2 produces, and `isDesktopDiarizationEnabled`.
- Produces:

```ts
// src/services/personalRecordingDiarizedSource.ts
export type DiarizationCheckpoint = {
  version: 1;
  provider: "deepgram";
  model: "nova-3";
  requestId: string;
  audioSeconds: number;
  diarizerArch?: string;
  turns: Array<{ speakerIndex: number; startedAt: string; text: string }>;
};

export const buildDiarizationCheckpointKey = (
  job: PersonalMediaUploadJobRecord,
  sourceId: string,
) => `personal/${job.ownerUserId}/${job.uploadId}/diarization/${sourceId}.json`;

export type DiarizedSourceDeps = {
  downloadAndNormalize(
    segment: PersonalRecordingSegmentRecord,
    sourceDir: string,
    signal?: AbortSignal,
  ): Promise<{ audioPath: string; durationSeconds: number }>;
  concatForPlayback(
    inputPaths: string[],
    outputPath: string,
    signal?: AbortSignal,
  ): Promise<void>;
  probeDurationSeconds(filePath: string, signal?: AbortSignal): Promise<number>;
  updateProgress(): Promise<void>;
  claim: PersonalMediaClaim;
};

export function processDiarizedRecordingSource(
  input: {
    job: PersonalMediaUploadJobRecord;
    source: PersonalRecordingSourceRecord;
    segments: PersonalRecordingSegmentRecord[]; // ordered by sequence
    sourceDir: string;
    signal?: AbortSignal;
  },
  deps: DiarizedSourceDeps,
): Promise<{
  audioPath: string;
  durationSeconds: number;
  failedChunks: 0;
  segments: TranscriptSegment[];
}>;
```

- `buildSegment(sequence, status?, source?)` in the fixtures, where `source`
  is `"owner_mic" | "system_output"` and defaults to `"owner_mic"`. For
  `system_output` it sets `segmentKey`, `sourceId`, `kind`, label
  `"System/Other"` and `sourceS3Key` accordingly. Also fix `startedAt`, which
  today produces an invalid timestamp for a sequence of 10 or more: build it
  from `new Date(Date.UTC(2026, 0, 6, 18, 0, sequence)).toISOString()`.

Flow of `processDiarizedRecordingSource`:

1. For each segment call `deps.downloadAndNormalize`. This leaves the original
   upload at `<sourceDir>/segment-<6-digit seq>/source` and the normalized
   `audio.mp3` beside it.
2. `deps.concatForPlayback` the normalized files into `<sourceDir>/audio.mp3`,
   exactly as today. This file feeds the playback mix only.
3. `fetchJsonFromS3<DiarizationCheckpoint>(buildDiarizationCheckpointKey(job, source.sourceId), signal)`.
   If it exists and `version === 1`, skip to step 7.
4. Build the provider input at `<sourceDir>/diarization-input.mp3` from the
   original `source` files in sequence order, in one encode: a concat list
   file read with `inputOptions(["-f", "concat", "-safe", "0"])` and encoded
   with `.noVideo().audioCodec("libmp3lame").audioBitrate("64k").audioChannels(1).audioFrequency(16_000)`,
   with no `-c copy`. Run it through `runFfmpegCommand` from
   `src/audio/ffmpegLifecycle.ts`. Boundaries are the running sum of
   `deps.probeDurationSeconds` of each `source` file, starting at 0. Do not use
   the client's `durationMillis`, and do not join the normalized MP3s: that is
   the stream-copy method the pre-integration check measured drifting about 5
   seconds per hour.
5. `requestDiarization({ audioPath, signal })`, then `buildSpeakerTurns`, then
   `mapOffsetToWallClock` for each turn's `startSeconds`.
6. Upload the checkpoint with
   `uploadObjectToS3(key, JSON.stringify(checkpoint), "application/json", { signal })`.
   If it returns `undefined`, throw `new Error("Diarization checkpoint could not be saved.")`.
7. Build one `TranscriptSegment` per turn. `userId` is the string `system:`,
   the upload id, `:speaker-` and the speaker index, for example
   `system:upload-1:speaker-2`. `username` and `displayName` are `Speaker 2`
   (the word Speaker, a space, the index). Also `startedAt`, `text`, and
   `source: "desktop_recording"`.
8. For each segment whose status is not `processed`, call
   `markPersonalRecordingUploadSegmentProcessed(segment, {}, deps.claim)`. No
   new transcript key is written. A segment that already has a key from an
   earlier per-segment attempt keeps it, and that key points at a genuine
   transcript of that segment, so a later per-segment fallback may reuse it or
   re-transcribe. Then `deps.updateProgress()` once.
9. Return `durationSeconds` as the sum of the segments'
   `Math.round(durationMillis / 1000)`, matching the existing branch.

Wiring in `processPersonalRecordingSegmentSource`, before its existing loop:

```ts
if (
  source.kind === "system_output" &&
  !acceptsPartialTranscription(job) &&
  (await isDesktopDiarizationEnabled())
) {
  try {
    return await processDiarizedRecordingSource(
      { job, source, segments, sourceDir, signal },
      deps,
    );
  } catch (error) {
    signal?.throwIfAborted();
    logDiarizationFailure(job, source, error);
    if (!(error instanceof DeepgramRequestError && error.terminal)) throw error;
  }
}
```

- `acceptsPartialTranscription(job)` is the existing final-attempt predicate
  (`attempts >= 3`). The final attempt never calls the provider, so a slow or
  failing provider cannot cost the recording its last try.
- `signal?.throwIfAborted()` comes first so a lost claim is rethrown as an
  abort and is neither logged nor treated as a provider failure.
- A terminal provider error falls through to the existing per-segment loop in
  the same attempt. Any other error fails the attempt, and the job's normal
  retry runs.
- `logDiarizationFailure` writes exactly one line:
  `console.error("DeepgramDiarizationFailed", { uploadId, sourceId, providerStatus, terminal, errorClass })`,
  where `providerStatus` and `terminal` are undefined for non-provider errors
  and `errorClass` is `error.name` cut to 80 characters. No message text.
- `deps` is built in the processing service from its private
  `downloadAndNormalizeRecordingSegment`, `concatAudioFiles`,
  `probeMediaDurationSeconds`,
  `() => updatePersonalRecordingProcessingProgress(job, instanceId)` and
  `personalMediaClaimForJob(job, instanceId)`.

- [ ] **Step 1: Extend the fixtures**

Change `buildSegment` as described and run the existing suite to prove nothing
else moved: `yarn jest src/services/__tests__/personalMediaUploadProcessingService.test.ts`
Expected: PASS, same count as before.

- [ ] **Step 2: Write the failing tests**

Add `jest.mock("../deepgramDiarizationService", ...)` keeping the real
`buildSpeakerTurns`, `mapOffsetToWallClock` and `DeepgramRequestError` through
`jest.requireActual`, and mocking `requestDiarization` and
`isDesktopDiarizationEnabled`. Default `isDesktopDiarizationEnabled` to
`false` in `beforeEach` so every existing test keeps its meaning. A helper
`desktopJobWithSystemSource()` builds a two-source manifest as the existing
"skips desktop sources that did not produce segments" test does, with two
`owner_mic` and two `system_output` segments.

```ts
describe("desktop diarization", () => {
  test("flag on: the system source becomes speaker turns and the mic is untouched", async () => {
    mockIsDesktopDiarizationEnabled.mockResolvedValue(true);
    mockRequestDiarization.mockResolvedValue(twoSpeakerResult());
    await runJob(desktopJobWithSystemSource());
    const transcript = uploadedTranscript();
    expect(
      transcript.segments
        .filter((s) => s.userId === "user-1")
        .map((s) => s.displayName),
    ).toEqual(["Me", "Me"]);
    expect(
      transcript.segments
        .filter((s) => s.userId.startsWith("system:"))
        .map((s) => [s.userId, s.displayName]),
    ).toEqual([
      ["system:upload-1:speaker-1", "Speaker 1"],
      ["system:upload-1:speaker-2", "Speaker 2"],
    ]);
    expect(transcript.text).toContain("[Speaker 1 @ ");
    expect(mockTranscribe).toHaveBeenCalledTimes(2); // mic segments only
    expect(recordingSegments.every((s) => s.status === "processed")).toBe(true);
    expect(
      mockUploadedObjects.has(
        "personal/user-1/upload-1/diarization/system_output.json",
      ),
    ).toBe(true);
  });

  test("flag off: output is identical to today", async () => {
    await runJob(desktopJobWithSystemSource());
    expect(mockRequestDiarization).not.toHaveBeenCalled();
    expect(
      uploadedTranscript().segments.some(
        (s) => s.displayName === "System/Other",
      ),
    ).toBe(true);
    expect(mockTranscribe).toHaveBeenCalledTimes(4);
  });

  test("a saved checkpoint is reused without calling the provider", async () => {
    mockIsDesktopDiarizationEnabled.mockResolvedValue(true);
    mockUploadedObjects.set(
      "personal/user-1/upload-1/diarization/system_output.json",
      JSON.stringify(checkpointFixture()),
    );
    await runJob({ ...desktopJobWithSystemSource(), attempts: 2 });
    expect(mockRequestDiarization).not.toHaveBeenCalled();
    expect(
      uploadedTranscript().segments.some((s) => s.displayName === "Speaker 1"),
    ).toBe(true);
  });

  test("a terminal provider error falls back to the per-segment transcript and logs once", async () => {
    mockIsDesktopDiarizationEnabled.mockResolvedValue(true);
    mockRequestDiarization.mockRejectedValue(deepgramError(401, true));
    const errorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    await runJob(desktopJobWithSystemSource());
    expect(
      uploadedTranscript().segments.some(
        (s) => s.displayName === "System/Other",
      ),
    ).toBe(true);
    const lines = errorSpy.mock.calls.filter(
      ([token]) => token === "DeepgramDiarizationFailed",
    );
    expect(lines).toHaveLength(1);
    expect(lines[0][1]).toMatchObject({
      providerStatus: 401,
      terminal: true,
      sourceId: "system_output",
    });
    expect(lines[0][1]).not.toHaveProperty("status");
  });

  test("a transient provider error fails the attempt and requeues", async () => {
    mockIsDesktopDiarizationEnabled.mockResolvedValue(true);
    mockRequestDiarization.mockRejectedValue(deepgramError(503, false));
    await runJob(desktopJobWithSystemSource());
    expect(lastJobStatus()).toBe("queued");
    expect(uploadedTranscript()).toBeUndefined();
  });

  test("the final attempt does not call the provider", async () => {
    mockIsDesktopDiarizationEnabled.mockResolvedValue(true);
    await runJob({ ...desktopJobWithSystemSource(), attempts: 3 });
    expect(mockRequestDiarization).not.toHaveBeenCalled();
    expect(
      uploadedTranscript().segments.some(
        (s) => s.displayName === "System/Other",
      ),
    ).toBe(true);
  });

  test("a silent system source completes with no system lines", async () => {
    // Review Focus 3
    mockIsDesktopDiarizationEnabled.mockResolvedValue(true);
    mockRequestDiarization.mockResolvedValue({
      words: [],
      requestId: "r",
      audioSeconds: 2,
    });
    const errorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    await runJob(desktopJobWithSystemSource());
    expect(
      uploadedTranscript().segments.every((s) => s.userId === "user-1"),
    ).toBe(true);
    expect(recordingSegments.every((s) => s.status === "processed")).toBe(true);
    expect(
      errorSpy.mock.calls.some(
        ([token]) => token === "DeepgramDiarizationFailed",
      ),
    ).toBe(false);
  });

  test("a failed checkpoint write fails the attempt", async () => {
    // Review Focus 4
    mockIsDesktopDiarizationEnabled.mockResolvedValue(true);
    mockRequestDiarization.mockResolvedValue(twoSpeakerResult());
    failUploadsMatching(/diarization\/system_output\.json$/);
    await runJob(desktopJobWithSystemSource());
    expect(lastJobStatus()).toBe("queued");
  });

  test("an abort during the request is not a diarization failure", async () => {
    // Review Focus 5
    mockIsDesktopDiarizationEnabled.mockResolvedValue(true);
    const controller = new AbortController();
    mockRequestDiarization.mockImplementation(async () => {
      controller.abort();
      throw controller.signal.reason;
    });
    const errorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    await runJob(desktopJobWithSystemSource(), controller.signal);
    expect(
      errorSpy.mock.calls.some(
        ([token]) => token === "DeepgramDiarizationFailed",
      ),
    ).toBe(false);
    expect(mockTranscribe).not.toHaveBeenCalledWith(
      expect.objectContaining({
        file: expect.stringContaining("system_output"),
      }),
    );
  });

  test("turn times are wall clock, offset from the segment that contains them", async () => {
    mockIsDesktopDiarizationEnabled.mockResolvedValue(true);
    mockRequestDiarization.mockResolvedValue(resultWithWordAt(1.5)); // ffprobe fake returns 1 s per segment
    await runJob(desktopJobWithSystemSource());
    const turn = uploadedTranscript().segments.find((s) =>
      s.userId.startsWith("system:"),
    );
    expect(turn.startedAt).toBe("2026-01-06T18:00:01.500Z"); // segment 1 starts at :01, plus 0.5 s
  });
});
```

`runJob`, `uploadedTranscript`, `lastJobStatus` and `failUploadsMatching` are
small helpers over the mocks the file already has (`mockUploadedObjects`, the
repository mock, `recordingSegments`). Name them to fit what the file already
uses if equivalents exist.

- [ ] **Step 3: Run and confirm they fail**

Run: `yarn jest src/services/__tests__/personalMediaUploadProcessingService.test.ts -t "desktop diarization"`
Expected: FAIL, speaker turns absent.

- [ ] **Step 4: Implement the new file and the wiring**
- [ ] **Step 5: Run the whole file**

Run: `yarn jest src/services/__tests__/personalMediaUploadProcessingService.test.ts`
Expected: PASS, the previous count plus 10.

- [ ] **Step 6: Commit**

`git commit -m "Diarize the desktop system source through Deepgram with checkpointed fallback"`

---

### Task 4: Tell the notes model what the labels mean

**Files:**

- Modify: `src/services/personalMediaUploadProcessingService.ts` (`finalizePersonalUploadContent`, `generateNotesForTranscript`, `generatePersonalUploadNotes`)
- Test: `src/services/__tests__/personalMediaUploadProcessingService.test.ts`

**Interfaces:**

- Consumes: the `Speaker N` segments from Task 3.
- Produces: `generatePersonalUploadNotes` accepts `diarized?: boolean`.
  `processPersonalRecordingContent` passes
  `true` when any transcript segment's `userId` starts with the diarized
  prefix (`system:`, the upload id, `:speaker-`), through
  `finalizePersonalUploadContent` and `generateNotesForTranscript`. Export a
  small `isDiarizedSpeakerId(job, userId)` helper from
  `personalRecordingDiarizedSource.ts` and use it both here and where Task 3
  builds the id, so the prefix is written once. The web-upload call site
  passes nothing.

When `diarized` is true, `participantRoster` is exactly this text (exported as
`DIARIZED_PARTICIPANT_ROSTER`); otherwise it is today's string. Nothing else
in the prompt variables changes, and `stripUnknownMentions` still runs with
empty id lists.

```text
Recorded with Chronote Desktop. "Me" is the person who made the recording. "Speaker 1", "Speaker 2" and so on are other people on the call, separated automatically by voice. A label is consistent within this recording but may sometimes be attached to the wrong person. Their names are unknown: refer to them by label and do not invent names.
```

This is a prompt variable value, not a prompt file, so no Langfuse promotion
is involved.

- [ ] **Step 1: Write the failing tests**

```ts
test("diarized recordings give the notes model the speaker-label roster", async () => {
  mockIsDesktopDiarizationEnabled.mockResolvedValue(true);
  mockRequestDiarization.mockResolvedValue(twoSpeakerResult());
  await runJob(desktopJobWithSystemSource());
  expect(getLangfuseChatPrompt).toHaveBeenCalledWith(
    expect.objectContaining({
      variables: expect.objectContaining({
        participantRoster: DIARIZED_PARTICIPANT_ROSTER,
        attendees: "Uploader",
      }),
    }),
  );
});

test("undiarized recordings keep today's roster", async () => {
  await runJob(desktopJobWithSystemSource());
  expect(getLangfuseChatPrompt).toHaveBeenCalledWith(
    expect.objectContaining({
      variables: expect.objectContaining({
        participantRoster:
          "Uploaded personal media. Speaker identities may be unknown.",
      }),
    }),
  );
});
```

- [ ] **Step 2: Run and confirm the first fails**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run and confirm both pass**
- [ ] **Step 5: Commit**

`git commit -m "Describe speaker labels to the notes model for diarized recordings"`

---

### Task 5: Secret, gated container wiring and alarm

**Files:**

- Modify: `_infra/secrets.tf`, `_infra/main.tf`, `_infra/tests/alert-delivery.tftest.hcl`
- Create: `_infra/alerts-deepgram.tf`, `_infra/tests/alerts-deepgram.tftest.hcl`

**Interfaces:**

- Produces: Secrets Manager secret `${local.secrets_prefix}/deepgram-api-key`;
  Terraform variable `ENABLE_DEEPGRAM` (bool, default `false`); container env
  `DEEPGRAM_API_KEY` only when the variable is true; alarm
  `${local.name_prefix}-deepgram-diarization-failed`.

Why the gate: a container secret with no version makes every new task fail to
start. Terraform seeds a placeholder version while the gate is off so that
cannot happen, and the gate keeps the key out of the container until the owner
has set the real one. Once the gate is on, Terraform stops managing that
version (destroying it leaves its `AWSCURRENT` label in place), so no later
apply can recreate it over the real key.

- [ ] **Step 1: Add the alarm to the delivery test, and watch Jest fail**

Add `aws_cloudwatch_metric_alarm.deepgram_diarization_failed,` to both lists
in the `every_alarm_notifies_the_critical_topic` run of
`_infra/tests/alert-delivery.tftest.hcl` (the `plan_options.target` list and
the `concat(...)` list).

Run: `yarn jest test/scripts/alarmDelivery.test.ts`
Expected: FAIL, the test file names an alarm the root does not define.

- [ ] **Step 2: Add the secret**

In `_infra/secrets.tf`, copying `openai_api_key` (same checkov skip comment,
`kms_key_id = aws_kms_key.app_general.arn`, `tags = local.secrets_tags`), with
name `${local.secrets_prefix}/deepgram-api-key` and description
`Deepgram API key (desktop speaker separation)`. Add its ARN to the
`ecs_secrets_policy` resources list and a `deepgram_api_key` entry to the
`secrets_manager_arns` output. No Terraform variable holds the value.

- [ ] **Step 3: Gate the container secret**

Declare `variable "ENABLE_DEEPGRAM" { type = bool, default = false }` beside
`ENABLE_LIVE_MEETING_DESCRIPTION`. In the `app_task` container definition,
wrap the `secrets` list with the same `concat([...], var.X ? [...] : [])` form
the `environment` list already uses, appending
`{ name = "DEEPGRAM_API_KEY", valueFrom = aws_secretsmanager_secret.deepgram_api_key.arn }`
when `var.ENABLE_DEEPGRAM` is true.

- [ ] **Step 4: Add the alarm**

`_infra/alerts-deepgram.tf`, copying `_infra/alerts-processing-retry.tf`:
metric filter `deepgram_diarization_failed` on
`log_group_name = local.app_log_group_name` with
`pattern = "\"DeepgramDiarizationFailed\""`, namespace
`"${local.name_prefix}/Logs"`, metric name `DeepgramDiarizationFailed`, value
`"1"`; alarm on `Sum`, period 300, one evaluation period, threshold 1,
`GreaterThanOrEqualToThreshold`, `treat_missing_data = "notBreaching"`,
`alarm_actions` and `ok_actions` both `[local.critical_alerts_topic_arn]`, the
standard tags block, and description
`Deepgram speaker separation is failing for desktop recordings. Affected recordings fall back to the unseparated transcript; check the Deepgram key, balance and status.`
Both resources use `count = local.alerts_enabled ? 1 : 0`. Reuse
`local.critical_alerts_topic_arn`; do not redefine it.

- [ ] **Step 5: Add a focused Terraform test**

`_infra/tests/alerts-deepgram.tftest.hcl`, modelled on
`_infra/tests/alerts-voice.tftest.hcl`: assert the filter's `log_group_name`
is `/ecs/meeting-notes-prod-bot` and its pattern is exactly
`"DeepgramDiarizationFailed"`.

- [ ] **Step 6: Verify**

```bash
terraform -chdir=_infra fmt
terraform -chdir=_infra init -backend=false -input=false
terraform -chdir=_infra test -no-color
yarn checkov
yarn jest test/scripts/alarmDelivery.test.ts
```

Expected: all pass. If Terraform or uv is not installed locally, say so in the
PR description and rely on the `Checkov (Terraform)` CI job, which runs the
same commands.

- [ ] **Step 7: Commit**

`git commit -m "Add the Deepgram secret, gated task wiring and failure alarm"`

---

### Task 6: Privacy notice and public docs

Use the `docs-authoring` skill. Dates below assume the PR merges on the day
the notice is written; set "Last updated" and the What's New date to the
actual merge date.

**Files:**

- Modify: `apps/docs-site/docs/legal/privacy.md`, `apps/docs-site/docs/whats-new/index.md`, `apps/docs-site/docs/features/feature-overview.md`

- [ ] **Step 1: Privacy policy**

- The summary bullet that says recordings are transcribed and summarized
  using OpenAI: add a sentence that the system audio of a Chronote Desktop
  recording is also processed by Deepgram to tell speakers apart, once that
  processing begins.
- Provider table: add a `Deepgram` row. What it handles: the system audio
  track of Chronote Desktop recordings (the other people on a call, not your
  microphone track), to transcribe it and separate speakers. State that
  requests opt out of Deepgram's model improvement program, so Deepgram keeps
  the audio and transcript only as long as it takes to process the request,
  and keeps request metadata for 90 days. State that Chronote stores speaker
  labels and text only: no voiceprints, and no recognition of a voice across
  recordings.
- Review the retention paragraphs that name "another provider", OpenAI and
  Langfuse. The general one already covers Deepgram; leave the two that are
  specific to corrections and the dictionary.
- Update `Last updated`.

- [ ] **Step 2: What's New**

Add an entry at the top of the current year, following the
"Meeting search privacy notice" entry's wording pattern:

```md
### Desktop speaker separation privacy notice (<Month Day>)

- Chronote Desktop recordings will soon label the other people on a call as Speaker 1, Speaker 2 and so on. To do that, the system audio track of a desktop recording will be sent to Deepgram for transcription and speaker separation. Your microphone track is not sent to Deepgram. This notice must be published before that processing begins. See the updated [Privacy Policy](/legal/privacy/#providers).
```

Check the anchor resolves to the provider section heading and adjust it if the
heading slug differs.

- [ ] **Step 3: Desktop feature docs**

In `apps/docs-site/docs/features/feature-overview.md`, under
`## Chronote Desktop recordings`: say that once speaker separation is enabled,
other people on the call appear as Speaker 1, Speaker 2 and so on in place of
System/Other; that the labels are assigned automatically by voice, are
consistent within one recording, can be wrong, and are not names; that Me is
always your microphone; and that using headphones keeps other people's voices
out of your Me track. Keep the existing System/Other description for
recordings made before it is enabled.

- [ ] **Step 4: Verify**

Run: `yarn docs:check && yarn markdownlint:check`
Expected: both pass.

- [ ] **Step 5: Commit**

`git commit -m "Publish the desktop speaker separation privacy notice and docs"`

---

### Task 7: Internal docs and the decision record

**Files:**

- Create: `docs/adr-20261208-desktop-diarization-deepgram.md`
- Modify: `docs/audio-transcription.md`, `docs/engineering/architecture.md`, `docs/engineering/configuration.md`, `docs/tts-stt-privacy-provider-plan.md`, `.github/copilot-instructions.md`, `README.md`, `AGENTS.md`, `docs/superpowers/specs/2026-11-27-desktop-diarization-design.md`

- [ ] **Step 1: ADR**

Follow `docs/adr-20261127-text-model-defaults.md` for format (Status, Date,
Owners with two trailing spaces, then Context, Decision, Consequences,
Alternatives Considered, Notes). Content, kept to about 60 lines:

- Context: desktop system audio mixes all remote speakers; OpenAI
  transcription on this path returns no timestamps.
- Decision: Deepgram `nova-3` supplies words and speakers for the system
  source, one request per source, anonymous labels, default-off global flag,
  per-segment fallback, `mip_opt_out` always.
- Consequences: a second audio provider; speaker labels can be wrong; no
  cross-recording identity; the mic stays in 60 second blocks.
- Alternatives: AssemblyAI (better vendor-run benchmark, non-zero retention,
  not evaluated); aligning a diarizer onto OpenAI text (no timestamps to align
  to); per-segment diarization (speaker ids are per request).
- Notes: the measured response times and drift from the spec's
  pre-integration check.

- [ ] **Step 2: Accuracy updates**

- `docs/audio-transcription.md`: in `## Personal upload transcription`, add a
  subsection covering the diarized system source (single encode from the
  original segment files, one request, checkpoint key, fallback rules, final
  attempt skips the provider). List the key under `## Config keys`.
- `docs/engineering/architecture.md`: add Deepgram to the AI stack line and
  the transcription services list.
- `docs/engineering/configuration.md`: `DEEPGRAM_API_KEY` as an optional key,
  next to the Notion optional secrets.
- `docs/tts-stt-privacy-provider-plan.md`: under the Deepgram bullets and the
  recommended provider path, note that Deepgram is now used for diarizing
  desktop system audio and link the ADR.
- `.github/copilot-instructions.md` and `README.md`: one clause each where
  transcription providers are listed.
- `AGENTS.md`: one standing rule, in the section that holds provider and log
  rules: new Deepgram code must log the HTTP status as `providerStatus`,
  because the OpenAI alarm filter matches `status: 429` anywhere in the app
  log group.
- The spec: set `Status` to implemented with the PR link, and record the
  owner's verdict from the pre-integration check (speaker labels judged good
  enough on 2026-12-08).

- [ ] **Step 3: Verify**

Run: `yarn markdownlint:check && yarn prettier:check`
Expected: both pass.

- [ ] **Step 4: Commit**

`git commit -m "Record the desktop diarization decision and update internal docs"`

---

### Task 8: Gates, pull request and handover

- [ ] **Step 1: Local gates**

```bash
yarn lint:check
yarn prettier:check
yarn test
yarn build:all
yarn docs:check
yarn agent:check
```

Expected: all pass. `yarn check:quality` needs a newer Node than this machine
may have; if it cannot run locally, say so and read the `Code Stats` and
quality ratchet results from CI. Only an `Outcome: regression` line is a real
failure.

- [ ] **Step 2: Open the pull request as ready for review**

Title: `[AGENT] Separate speakers in Chronote Desktop recordings with Deepgram`.
The description states: the flag is off by default so merging changes no
behaviour; the docs delta is the privacy notice and desktop section; the
owner-only rollout steps below; and any gate that could not be run locally.
End it with the attribution line. Then follow the `pr-post-push-sop` and
`pr-review-recycle` skills until checks are green and every AI review thread
is answered and resolved. Do not merge.

- [ ] **Step 3: Hand the rollout to the owner**

These steps are the owner's. List them in the PR description and in the final
report:

1. Merge the PR. Production deploys the code with the flag off and the secret
   unreferenced.
2. Create a Deepgram API key scoped for production use (not the owner key
   used for the check) and one for Sandbox.
3. Dispatch a Terraform plan and apply for each environment. This creates the
   secret, seeded with a placeholder value, and the alarm. The placeholder
   makes the order of steps 4 and 5 safe (an early flag cannot block task
   start), but the real key is still required for speaker separation to work.
4. Put the key values into the two new secrets.
5. Set the GitHub Actions environment variable `TFVAR_ENABLE_DEEPGRAM=true`,
   plan and apply again, then run a backend deploy so the service picks up the
   new task definition. That plan shows
   `aws_secretsmanager_secret_version.deepgram_api_key_placeholder` being
   destroyed. This is expected: the destroyed version keeps its `AWSCURRENT`
   label, so whichever value is current stays in place, and Terraform manages
   no version afterwards. If the flag is ever set back to false, the next
   apply recreates the placeholder as the current value; re-put the real key
   before turning it on again.
6. Sandbox: turn the flag on in the admin config page, make a desktop
   recording, and confirm Speaker labels appear. Then put a bad key in the
   Sandbox secret, record again, and confirm the alarm email arrives and the
   recording still completes with System/Other. Restore the key.
7. Production: turn the flag on no earlier than 7 days after the privacy
   notice was published.
8. Add a `nova-3` model price for the `input_audio_seconds` usage key in
   Langfuse if cost should show on the traces.
9. Add the checkpoint object
   (`personal/<ownerUserId>/<uploadId>/diarization/<sourceId>.json`) to the
   meeting deletion runbook in `chronote-ops`.

Turn the flag off if more than 5% of desktop jobs fall back over 7 days,
Deepgram changes its retention terms, or any report shows notes wrong because
of a misattributed speaker. Turning it off needs no migration.

---

## Out of scope

- Sending the mic source to Deepgram, so "Me" becomes turns too.
- Renaming speakers, inferring names, or recognising a voice across
  recordings.
- Listing speakers as meeting attendees or participants. Diarized speakers
  appear in the transcript and timeline only.
- Diarizing web uploads or the legacy whole-file desktop source.
- Echo or bleed suppression, and any desktop client change.
- Re-processing existing recordings.
- A `processing.diarization` outcome field or a user-visible notice when a
  recording falls back.

## Changes during implementation (2026-12-08)

- Any Deepgram request error, transient or terminal, now falls back to the
  per-segment OpenAI path for that source in the same attempt instead of
  failing the attempt for transient errors, so a Deepgram outage never costs a
  recording a retry.
- Only Deepgram request errors log the `DeepgramDiarizationFailed` alarm
  token. Other failures, such as a segment download or checkpoint write, fail
  the attempt without it.
- A failure preparing the provider input (the joined encode, a duration
  probe, or opening the encoded file) also falls back in the same attempt and
  logs `DiarizationInputFailed`, which has no alarm.
- The final attempt reuses a saved checkpoint when one exists but never calls
  the provider; without a checkpoint it uses the per-segment path.
