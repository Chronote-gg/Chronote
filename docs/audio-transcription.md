# Audio Transcription Flow

## Overview

Chronote records voice audio, builds per speaker snippets, and runs transcription in two passes. A fast pass gives early results during short pauses, while the slow pass finalizes a snippet after longer silence or a max snippet wall. The system keeps longer contiguous snippets to preserve accuracy. Each snippet is one ASR request with no prompt, the server dictionary terms as keyword hints unless enforced speech detection judged the snippet uncertain or was unavailable, and a language hint only when the server pins one, followed by deterministic guards. The final transcript uses a verified full-snippet fast result when reuse is enabled and the audio qualifies. Otherwise the slow pass decides the final text. No language model rewrites individual snippets. See [ADR-20261116](adr-20261116-transcription-simplification.md).

## Product decisions

- Dual-pass transcription: Fast transcriptions provide a preview. `transcription.fastFinalization.enabled` lets an exact fast result become final when it covers the full audio and passes the reuse checks. Otherwise the slow pass is authoritative.
- Minimum snippet size: Short snippets are skipped to avoid sending noise or partial audio to transcription.
- Max snippet wall: A snippet is forced to finalize when it grows too long, even if a speaker never fully pauses.
- Interjection ordering: Optional interjection splitting finalizes paused snippets when another speaker interjects, so ordering is closer to the actual conversation.

## Technical decisions

- Snippets are per speaker and store raw PCM chunks, a start timestamp, and recent fast transcript metadata.
- Fast transcription is triggered after the fast silence threshold and only when snippet duration exceeds the minimum snippet seconds.
- Slow transcription finalizes after the slow silence threshold or after the max snippet wall.
- New Discord recordings reuse the latest nontrivial fast transcript when verified speech coverage matches the full PCM buffer and speech policy, and the slow noise gate allows it. Missing or unmatched coverage and forced transcription follow normal slow-pass processing. Operators can disable reuse globally or per server.
- A settled slow result is authoritative, including an empty one a guard suppressed. An earlier fast result never resurfaces for that snippet, so the compiled notes input, `transcript.json` segments and the live timeline agree.
- Interjection splitting checks for a validated interjection snippet before finalizing other paused snippets.
- The noise gate checks peak levels in short windows and skips snippets that are very quiet and lack speech-like peaks. With fast reuse enabled, a slow noise-gate rejection makes the final text empty. With reuse disabled, a skipped slow request retains the existing preview fallback.
- The ASR model is `models.transcription` (only option `gpt-transcribe`; a stored retired `gpt-4o-transcribe` or `gpt-4o-mini-transcribe` resolves to it with one warning). Personal uploads use the same key. Requests send `temperature: 0`, `response_format: "json"` and `include: ["logprobs"]`, with no `prompt`, so the provider has no glossary text to echo back. Personal uploads send no keywords and no language hint.
- What each model accepts comes from the capability table in `services/transcriptionRequest.ts`, never from guessing: `gpt-transcribe` takes `keywords` and a `languages` list (the API refuses `language` and `languages` together), while `gpt-4o-transcribe` and `gpt-4o-mini-transcribe` reject both `keywords` and `languages` with HTTP 400 and take the singular `language`. An unknown model id throws.
- Dictionary terms steer recognition as `keywords`: terms only, no definitions, chosen by `buildDictionaryPromptLines` (newest `updatedAt` first, then alphabetical) within `dictionary.maxEntries` and `dictionary.maxChars.transcription`, capped at 20 per request (`TRANSCRIPTION_KEYWORD_LIMIT`). Terms are whitespace-normalized, and a term containing `<` or `>` is skipped, because one such keyword makes the API reject the whole request. Fast and slow passes both send them. Definitions feed notes, cleanup, ask and other text prompts.
- Keywords are sent when speech detection assessed the snippet as `speech` or enforced no decision (`off`, `shadow`, forced admission). They are withheld only when `enforce` mode ran and assessed the snippet `uncertain` or the detector was unavailable and the snippet was admitted anyway, because uncertain noise sent with keywords came back as a lone keyword. With detection off every admitted snippet carries them.
- Guardrails include a loudness gate (noise gate metrics plus token logprobs), hard silence suppression, a syllable rate gate for short snippets, and suppression of punctuation-only output.

## Discord DAVE readiness diagnostics

Run this query in CloudWatch Logs Insights against the bot worker log group.
Each row is the first rejected packet Chronote observed for a DAVE reset in a
meeting. It shows when the reset happened and what triggered it. It carries
only the internal meeting ID and receiver state.

```text
filter @message like /DAVE pending input /
| parse @message /DAVE pending input (?<payload>\{.*\})/
| fields jsonParse(payload) as dave
| display @timestamp, @logStream, dave.meetingId, dave.meetingAgeMs,
    dave.daveResetReason, dave.daveResetAgoMs, dave.daveTransitionAgoMs,
    dave.networkingCode, dave.daveKeyPackageDisposition, dave.daveInvalidationDisposition
| sort @timestamp desc
```

- `initial` identifies a newly initialized DAVE session. Compare meeting age
  and reset age to distinguish a slow initial join from a new session created
  later in the call.
- `epoch-1` means Discord asked the client to initialize a new group. An
  `invalid-commit` or `invalid-welcome` means processing the group update
  failed. `decrypt-failures` means consecutive decrypt errors triggered a reset.
- Networking code `5` means the voice WebSocket was resuming, and `4` means
  it was ready. If either reply disposition is `skipped-resuming`, test whether
  sending that reply after resume lets the group become ready again.
  `send-returned` confirms the local send call returned.
- Compare the existing `DAVE reset readiness summary` in the same log stream
  for aggregate time-to-ready buckets and resets that were still pending at
  teardown. The packet-drop rows count affected reset episodes.
- At capture stop, `DAVE receive loss summary` logs rejected packets observed
  before readiness and failed decrypts that returned a dropped packet after
  readiness. The times locate the first and last drop in the meeting. Their
  difference includes any quiet time between drops. These counters do not
  measure lost speech or packets that never reached the receiver.
- The finished meeting warns when the total measured audio loss could exceed
  two seconds. The total adds DAVE loss across speakers and resets to the
  duration of missing PCM checkpoint objects. A failed decrypt leaves the
  actual duration unreadable, so DAVE uses the
  [Opus RTP maximum of 120 ms per packet](https://www.rfc-editor.org/rfc/rfc7587.html#section-4.2).
  Meeting history keeps the loss estimates in the private `audioLoss` field.
  Unknown gaps and missing non-audio checkpoints still warrant a warning.

## Snippet ASR retries

Each snippet request owns at most four ASR attempts, including
the first. Only connection failures, timeouts and HTTP 408, 409, 429 or 5xx
responses can retry. Cancellation, local input failures, other 4xx responses,
quota exhaustion and an explicit `x-should-retry: false` are terminal.
A keyword rejection (HTTP 400 naming `keywords` or an indexed keyword, or
`invalid_value` with no `param`) is retried
once without keywords, as one of the four attempts, with a warning and
`chronote_transcription_keywords_rejected_total`. Other 400s stay terminal.
Once that fallback succeeds, later snippets in the same meeting omit keywords
for that model. A failed fallback leaves later dictionary hints enabled.
Guards and attachment failures do not retry ASR.

Each attempt opens and closes a fresh upload stream and disables SDK retries
for that snippet request.

Retries use Cockatiel's decorrelated exponential backoff, starting at 128 ms
with exponent 2 and a 30,000 ms cap. Valid Retry-After values from 0 through
60,000 ms take precedence. Cancellation interrupts backoff and prevents new
dispatches; issued requests and streams still settle before cleanup.

The shared bulkhead holds four complete logical transcriptions
(`TRANSCRIPTION_MAX_CONCURRENT`) with up to 100 queued jobs, for every meeting
on the task. Logical starts are spaced by 300 ms
(`TRANSCRIPTION_RATE_MIN_TIME`), so the task sends at most about 200 requests
a minute. Until 2026-11-27 it was two and 800 ms (about 75 a minute), below
the roughly 120 a minute that three long meetings on one task demand. The
account limit, 30,000 `gpt-transcribe` requests a minute with no audio or token
limit header, was read on 2026-11-27 from the `x-ratelimit-*` headers of the
development key, which may not be the production project; read the same
header from a production response after deploy. If production's
limit is lower, a 429 still retries with its Retry-After (up to 60 s) or
backoff, and exhausted 429s count toward the breaker. PCM to WAV conversion
and speech detection run before a job enters the bulkhead, and the Langfuse
MP3 encode inside it is limited to one at a time, so the extra slots add
waiting on the network rather than CPU work. A slot is held until that encode
drains, so with Langfuse tracing on, throughput is also capped by encode time;
check `transcriptionQueueWaitMs` after deploy. A full queue
refuses a job at once without reaching the provider; the failure log line
carries `reason: "queue_full"` and the `passMode`, and the snippet outcome
metric records `queue_rejected` rather than `provider_error`.

The fast pass makes most of the calls and its text is only a live preview, so
it gives way first: once 50 jobs (`TRANSCRIPTION_FAST_MAX_QUEUED`) are waiting,
a fast request is shed before its audio is converted or assessed
(`reason: "fast_shed"`) and the remaining slots stay free for slow snippets.
The queue is shared by the whole worker, so one heavy meeting also sheds the
live previews, and delays live voice replies to the slow pass, in every other
meeting on that task. With fast finalization on, a snippet whose fast
revisions were all shed has no fast text to reuse, so its slow pass becomes a
full provider call; shedding moves that work to the slow pass rather than
removing it. A shed or failed fast pass
leaves the snippet untouched: it sets no `transcriptionFailed`, so it never
counts toward the three-failed-segment floor, and the slow pass still
transcribes the snippet. A refused slow snippet is marked failed and
`transcriptionQueueRejected`, and is not retried live. One such snippet is
enough for the finish to hand the meeting to recovery, bypassing the
three-failed-segment floor, because no provider heard that speech and its
saved audio is intact; recovery then re-transcribes it.
Waiting in the queue has no deadline of its own: an aborted meeting's queued
jobs are dropped only when they reach the front.

The breaker counts
five exhausted transient ASR operations before opening for 10,000 ms;
unrelated guard errors cannot trip it. Text Responses and personal upload
retry policies are separate.

## Personal upload transcription

Personal uploads and desktop recordings send no `language` hint, so the
provider detects the spoken language. A forced English hint badly truncated
non-English recordings.

Live meeting snippets take their hint from the `transcription.language`
setting (global superadmin and server admin scopes, default `auto`). `auto`
omits the language hint so the provider detects the language; any other
value is sent as an ISO-639-1 code, as `languages: [code]` to `gpt-transcribe`
and as `language` to the older models. Pinning is recommended for servers that
mostly speak one language other than English: on short Japanese clips, auto
detection returned another language on 1.8% of runs, all on clips under one
second, while a pinned `ja` returned none. The value is captured in the
meeting runtime config when the meeting starts, frozen into the saved
recording settings, and reused by recovery. Records saved before the setting
existed parse as `en`, which is what they were transcribed with.

Normalized audio is always split into
`PERSONAL_UPLOAD_TRANSCRIPTION_CHUNK_SECONDS` (300 s) chunks before
transcription, regardless of file size. The transcription model caps output
near 2,000 tokens per request, so a whole file under the 25 MB request limit
(about 55 minutes at the 64 kbps normalization bitrate) used to come back
silently truncated.

### Diarized desktop system audio

With `transcription.diarization.enabled` on and `DEEPGRAM_API_KEY` set, the
`system_output` source of a desktop recording is transcribed and split by
speaker in one Deepgram `nova-3` request instead of per segment. The
microphone source is unchanged.

- The provider input is a single encode from the original segment uploads,
  not a stream copy of the normalized MP3s, which drifted about 5 seconds per
  hour. Segment boundaries come from probing the originals, and each turn's
  offset maps back to its segment's wall-clock start.
- Before the result is checkpointed, the duration Deepgram reports is compared
  with the probed total of the originals. A result more than 5 seconds short
  means the encode lost audio, so later turns would be stamped early and the
  rest of the system audio dropped; it is treated as an input failure below
  and no checkpoint is written. A longer result is accepted.
- The result is checkpointed at
  `personal/<ownerUserId>/<uploadId>/diarization/<sourceId>.json`, so a retried
  attempt reuses it instead of calling the provider again. A checkpoint that
  does not parse is ignored and replaced, as if it were missing. The checkpoint
  holds verbatim transcript text. It is not attempt-scoped, no lifecycle rule
  expires it, and it must be removed with the meeting. It sits under the same
  `personal/<ownerUserId>/<uploadId>/` prefix as the attempt artifacts, so
  deleting that whole prefix covers it, while a deletion that enumerates only
  the `attempt-N/` artifacts would miss it.
- Speakers are anonymous (`Speaker 1`, `Speaker 2`), and the notes prompt gets
  a roster that says so.
- Any Deepgram request failure logs `DeepgramDiarizationFailed` and falls
  back to per-segment transcription for that source in the same attempt. The
  line carries `providerStatus`, `terminal`, and `causeClass`, the class name
  of the underlying error (for example `TypeError` for a network failure,
  `TimeoutError` for the 240 second timeout, `ZodError` for an unreadable
  body), never its message. A response whose words carry no speaker labels
  counts as a Deepgram fault too, with `causeClass`
  `MissingSpeakerLabelsError`: it means the diarizer did not run, which no
  single recording's audio can cause, so it is alarmed.
- A failure preparing the provider input (the single encode, probing an
  original, opening the encoded file, or a result shorter than the input)
  also falls back in the same attempt. It logs `DiarizationInputFailed` with `uploadId`, `sourceId` and
  `errorClass` only. No alarm watches it: it describes one recording's audio,
  not a provider outage.
- Failures the per-segment path would hit too (segment download, playback
  concat, checkpoint write, a lost claim) log neither token and fail the
  attempt so it retries. The final attempt, which accepts a partial
  transcript, never calls the provider: it reuses a saved checkpoint when one
  exists and otherwise uses the per-segment path.
- The Deepgram key lives in a Secrets Manager secret that Terraform seeds with
  a placeholder only while `ENABLE_DEEPGRAM` is false. The first apply with it
  true shows `aws_secretsmanager_secret_version.deepgram_api_key_placeholder`
  being destroyed. That is expected: destroying a version that holds
  `AWSCURRENT` leaves the label in place, so whichever value is current stays
  current and task start is not blocked. Put the real key before or after that
  apply; speaker separation only works with a real key. Setting the flag back
  to false recreates the placeholder as the current value, so re-put the real
  key before turning it on again.
- Triage: `DeepgramDiarizationFailed` with `providerStatus` 401 means check
  whether the current secret value is still the placeholder.

See `docs/adr-20261208-desktop-diarization-deepgram.md`.

### Deleting a personal recording

No code deletes these objects and the transcripts bucket has no expiry rule
for them, so removing a personal desktop recording is a manual operation that
must cover every location it occupies:

- S3 upload root `personal-media-uploads/<ownerUserId>/<uploadId>/`, holding
  the uploaded source segments under `segments/` (or `source.<ext>` for a
  single-file upload).
- S3 artifact root `personal/<ownerUserId>/<uploadId>/`, holding the
  `attempt-N/` audio and transcript artifacts and the `diarization/`
  checkpoints. Delete the whole prefix, not only the attempt keys.
- DynamoDB: the `PersonalMediaUploadJob` record, its
  `PersonalRecordingSegment` records, the `MeetingHistory` record, and its
  `MeetingUserIndex` pointers (the owner's own, plus one per user or server
  share).

Deleting the `MeetingHistory` record lets the search projection remove the
meeting's vectors on its own; confirm that if the meeting was indexed.

## Langfuse audio attachments

When Langfuse tracing is enabled, each transcription snippet uploads an audio attachment to the trace for debugging.

- The attachment is always an MP3 generated from the snippet WAV file.
- Encoding is VBR quality 6, mono, 16 kHz to keep size down while staying intelligible.
- Attachments are skipped if the MP3 exceeds 8 MB.
- The MP3 file is temporary and is deleted after its bytes are prepared for the attachment.
- The compressed MP3 is for observability only and does not affect transcription quality.

Attachment preparation and ASR run concurrently inside the same transcription
generation. The generation and snippet WAV remain owned until attachment work
and its trace update have settled, including when ASR fails. A cancellation
check after this drain prevents a late abort from publishing a successful
snippet. Queued attachment work skips encoding after cancellation; running
ffmpeg encoding still cannot be cancelled and must finish before cleanup.

## Langfuse usage and cost

Transcription traces report the usage OpenAI returns. The default
`gpt-transcribe` reports duration, recorded as the `input_audio_seconds` usage
key and priced per second. `gpt-4o-transcribe` and `gpt-4o-mini-transcribe`
report tokens, recorded as `input`, `output` and `total` and priced per token.

- Returned usage is retained even if a later guard or cancellation fails.
- Each trace records whether token accounting is `priced`, `partial`, or
  `unpriced`. A duration-only response counts as `unpriced` here even though
  its `input_audio_seconds` usage carries a per-second price.
  Existing request counts describe returned responses. A transient failure
  followed by one priced response has one returned request but partial cost.
- Attempt counters distinguish SDK invocations, actual fetch entries and
  extra invocations. A fetch entry is not proof of provider
  receipt or billing; a lost response has unknown usage.
- Attempt usage coverage is `not_attempted`, `complete`, `partial` or
  `unknown`. Valid duration usage is known but does not establish token
  pricing. Complete pricing requires priced usage for every dispatch.
- Snippet `input_audio_seconds` comes only from reported duration usage.
  `transcriptionEstimatedAttemptAudioSeconds` is a separate estimate when
  local audio duration is known. Missing responses never imply zero billing.
- `transcriptionQueueWaitMs` measures bulkhead and logical-start limiter wait.
  Aggregate accounting is attempted inside the existing generation on success,
  failure and cancellation, before attachment drainage. Diagnostic failures
  cannot replace the provider result.

Attempt metadata uses the `transcription` prefix for `SdkInvocationCount`, `HttpDispatchAttemptCount`,
`RetryCount`, `KnownUsageAttemptCount`, `UnknownUsageAttemptCount` and
`AttemptUsageCoverage`. These diagnostics add no content or identifiers.
Existing two-argument accounting callers retain their legacy operational
duration fallback; that fallback is not attributed token cost.

Pricing checklist:

- Match the deployed transcription model definition (default `gpt-transcribe`)
  against that exact model name. `gpt-transcribe` reports duration usage
  rather than tokens, so it needs a per-second price.
- For the token-reporting models, set `input` and `output` per-token prices to
  the current OpenAI rates.
- Keep the usage keys and model definition aligned; Langfuse price keys must
  exactly match the generation's usage-detail keys.
- Verify new production observations show usage (seconds or tokens) and
  non-null cost before treating cost coverage as complete.

## Config keys

All values are set via the config system. For the noise gate, only `enabled`, `applyToFast`, and `applyToSlow` support server overrides. The numeric thresholds remain global-only.

- `transcription.language`
- `transcription.fastSilenceMs`
- `transcription.slowSilenceMs`
- `transcription.minSnippetSeconds`
- `transcription.maxSnippetMs`
- `transcription.fastFinalization.enabled`
- `transcription.interjection.enabled`
- `transcription.interjection.minSpeakerSeconds`
- `transcription.suppression.enabled`
- `transcription.suppression.hardSilenceDbfs`
- `transcription.suppression.rateMaxSeconds`
- `transcription.suppression.minWords`
- `transcription.suppression.minSyllables`
- `transcription.suppression.maxSyllablesPerSecond`
- `transcription.noiseGate.enabled`
- `transcription.noiseGate.windowMs`
- `transcription.noiseGate.peakDbfs`
- `transcription.noiseGate.minActiveWindows`
- `transcription.noiseGate.minPeakAboveNoiseDb`
- `transcription.noiseGate.applyToFast`
- `transcription.noiseGate.applyToSlow`
- `transcription.diarization.enabled` (global only, default off)
- `models.transcription`
- `dictionary.maxChars.transcription` (with `.pro` and `.cap`), the character budget for keyword hints

Stored values for removed keys (`transcription.promptEcho.enabled`, `transcription.vote.enabled`,
`transcription.finalPass.enabled` and `models.transcriptionCoalesce`) are
ignored. Saved recordings that carry them still parse and recover; recovery
re-transcribes uncovered audio with the frozen model (a retired one runs on
`gpt-transcribe`, logged once) and language, no prompt,
and keywords rebuilt from the saved dictionary entries and saved
`dictionary.maxChars.transcription` budget when the frozen model accepts them.
Recovery never sends a piece at or under the lower of the meeting's saved
`transcription.minSnippetSeconds` and `MINIMUM_TRANSCRIPTION_LENGTH` (0.3 s):
the provider rejects such a sliver as corrupt audio on every attempt, and one
failed piece fails the whole recovery attempt, so the sliver is covered as
empty text instead. The saved value only lowers the floor, because a residual
range is often a fragment of a longer turn and a raised minimum would drop
real speech. Recovery shares the live queue, so a piece the queue refuses is
retried within the attempt up to four times, 5 s apart
(`RECOVERY_QUEUE_RETRIES`, `RECOVERY_QUEUE_RETRY_DELAY_MS`), before it fails
the attempt as before.

## Interjection behavior

Interjection splitting is guarded to avoid fragmenting snippets on noise.

- Interjection splitting is disabled by default.
- The interjector must produce a snippet that meets `transcription.interjection.minSpeakerSeconds`.
- Only paused speakers are finalized. Active speakers are not split.
- Paused snippets are only finalized if their most recent pause began within `transcription.slowSilenceMs` of the interjection start.

## Noise gate behavior

The noise gate is a lightweight, peak-based check to skip clips that are very quiet.

- The gate splits audio into short windows and measures peak dBFS per window.
- A noise floor is estimated from low percentile windows, then windows above the noise floor plus the configured offset count as active.
- A snippet is skipped only when the overall peak stays below the configured threshold and there are too few active windows.
- Forced transcriptions, such as live voice commands, bypass the gate and quiet-audio suppression.
- Low-confidence transcripts from quiet audio are suppressed using token logprobs, even when a snippet makes it past the gate. Quiet audio uses avg or min logprob checks.
- Hard silence suppression drops snippets whose peak stays below `transcription.suppression.hardSilenceDbfs`, regardless of logprobs.
- Syllable rate suppression drops short snippets that exceed the configured syllables-per-second threshold once word and syllable minimums are met.
- Punctuation-only outputs are treated as trivial text and suppressed.

## Cleanup behavior

Transcription cleanup runs on the compiled transcript text. The structured transcript JSON stores per snippet text without cleanup. This keeps cleanup optional and limits the risk of rewriting per speaker segments during the capture phase.

During one normal finalization, the notes and upload compilations reuse a
settled cleanup result only when the existing retention rule accepts it and
the formatted transcript, rendered prompt and provenance, effective model,
parameters and retention ratio match. Nonempty cues, including whitespace,
change that request and require cleanup again. Failed or rejected cleanup
leaves the upload compilation its retry opportunity.

Reuse belongs to that finalization's compiler and is never persisted or
shared across meetings. Cancellation artifact compilation has a fresh
lifetime. Recovery independently uses its saved v1 prompt/settings and durable
processed-text checkpoints. Selected transcript membership is captured before
asynchronous cleanup, so files arriving later remain supplemental evidence.

## One-time speech-filter listening check

This is an operator command, not a customer feature or a scheduled job. It extracts a small private batch from explicitly selected completed meetings without calling ASR or replaying the detector. It changes neither enforcement nor production storage. Deploy the receipt-producing code before expecting new evidence; historical empty omissions are not rejection receipts.

1. Through the existing private operator tools, read only the selected meeting history rows and export their committed `checkpoint` pointers into a local, untracked JSON file. Do not include transcript bodies. Select at most three completed meetings. Each entry must explicitly bind the meeting ID:

   ```json
   [
     {
       "meetingId": "SELECTED_MEETING_ID",
       "checkpoint": { "...": "exact saved checkpoint pointer" }
     }
   ]
   ```

2. Build the source with `yarn build`. In an authorized operator environment with the existing AWS credential chain, run:

   ```sh
   node scripts/speech-detection/listening-batch.mjs --checkpoints selected.json --account EXPECTED_ACCOUNT_ID --region us-east-1 --bucket VERIFIED_RECORDING_BUCKET --out PRIVATE_NEW_DIRECTORY
   ```

   Refresh account, region, bucket and meeting identity through the intended private AWS tools first. The command checks STS account and S3 bucket owner. It only uses `GetCallerIdentity` and `GetObject`, never lists meetings, writes production data, or provisions credentials. Do not copy credentials into arguments. Output must be a fresh private directory outside the checkout. Paths inside the checkout, including `.cache/`, are rejected; symlinked parent directories are resolved before this check. On Windows, use a private user directory with appropriate existing ACLs.

3. Open the numbered WAVs with an ordinary local player. The command selects up to ten distinct rejected inputs, prioritizing final omissions and short clips, and up to three short retained transcript controls. Fast/slow decisions for identical inputs are grouped; overlapping inputs are kept distinct. Controls prove retained correspondence to a transcript, not a saved positive detector decision. They still need human listening. Selection is biased and cannot establish a production error rate.

   Every exact rejected clip is checked against its recorded input hash/length and the original saved PCM objects. The manifest distinguishes `request_skipped`, `final_omission`, and `transcript_present`. The last only means that the same snippet later had transcript text; it does not prove the rejected subinterval was transcribed. Optional `-context.wav` files include at most two seconds either side inside one verified contiguous piece. The manifest marks the exact tested interval within context; unavailable context does not invalidate the exact clip. No names or transcript text are exported.

4. Record brief speech / non-speech / unclear observations locally, tied to clip numbers. Report any speech found in a rejected clip for investigation. Human findings never automatically tune thresholds or change settings. Keep aggregate skipped requests separate from distinct audio inputs and billing.

5. Delete the temporary batch and local checkpoint selection after the check, retaining only minimized findings and necessary private references. Do not commit recordings, transcript bodies or the private manifest. Original recording retention/deletion rules still apply.

Exit 0 means a full batch awaits listening, not that quality passed. Exit 2 means incomplete coverage; inspect the private `manifest.json` gaps. Exit 1 means the command could not complete. Missing receipts, unavailable/deleted/corrupt PCM, identity mismatches and missing enforcement settings are explicit gaps. The script does not guess, substitute mixed recordings, or label a fresh model judgment as historical evidence. A stale pointer can outlive a history-row deletion, so operators must obtain fresh authorized pointers and honor deletion requests, never reuse cached selections to bypass access removal.

Local checks: `node --test scripts/speech-detection/listening-batch.test.mjs` after building, plus `test/services/recordingContentService.test.ts`.
