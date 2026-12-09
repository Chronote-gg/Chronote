# Desktop recording diarization: bake-off, then integration

- Status: Implemented in the desktop-diarization branch (pull request
  [#704](https://github.com/Chronote-gg/Chronote/pull/704)).
  Approved by owner 2026-11-27. Decision record:
  `docs/adr-20261208-desktop-diarization-deepgram.md`
- Date: 2026-11-27
- Owner: BASIC

## Revision 2026-12-08: Deepgram only

This section supersedes the two-provider bake-off below. Where it conflicts
with later text, this section wins.

**Decision (owner).** Use Deepgram and skip the comparison. An account already
exists, the integration is nearly the same for any vendor (one service file
would change), and the only evidence against Deepgram was a competitor-run
benchmark. AssemblyAI is out of scope, so its retention conditions, Biometric
Data Addendum step and the cpWER tie-break no longer apply.

**Phase 0 becomes a short pre-integration check, not a scored bake-off.** No
hand labelling and no numeric gates. Two things are checked before the
integration is planned:

1. A full 2 h system source returns from Deepgram inside its 10 minute limit,
   with the elapsed time recorded. If it does not, the integration needs a
   different shape (two overlapping requests, or an async callback).
2. The owner reads Deepgram's output on three or four normal recordings and
   judges whether the speaker labels are right often enough to help. Ranking
   the blind notes (current against diarized) on those recordings is optional.

If both look fine, the next step is the Phase 1 integration plan. If the labels
are visibly wrong, stop and reconsider the vendor.

The harness built for the bake-off already runs Deepgram alone and needs no
rebuild. Its scoring, labelling and AssemblyAI code is simply unused.

**What changed in Chronote since this was written (checked against
`origin/master` on 2026-12-08).**

- The transcription model is already `gpt-transcribe`; the
  `gpt-4o-transcribe` migration this document called separate, mandatory work
  is done. The conclusion drawn from it still holds: OpenAI returns no
  timestamps on this path, so the diarizing provider must supply the words for
  the source it diarizes.
- The desktop recording path in
  `src/services/personalMediaUploadProcessingService.ts` is essentially
  unchanged (a renamed classifier and an exported `runFfmpeg`), so the Phase 1
  flow below still fits. `TranscriptSegment` gained an optional
  `speechRangesMs`.
- `src/services/meetingTimelineService.ts`, `src/config/registry.ts`,
  `src/types/db.ts` and the privacy policy changed substantially. The Phase 1
  plan must re-read them; line references in this document are stale.
- Desktop capture is unchanged where it matters: two sources, 60 s segments,
  a 2 h cap per source, and local recordings are still deleted after a
  successful upload.
- No diarization or Deepgram work exists upstream.

**Failure handling as implemented (2026-12-08).** Any Deepgram request error,
including a transient one (5xx, 429, timeout, network error or unreadable
body), falls back to the per-segment OpenAI path for that source in the same
attempt instead of failing the attempt, so a Deepgram outage never costs a
recording a retry. Only Deepgram request errors log the
`DeepgramDiarizationFailed` alarm token; other failures, such as a segment
download or checkpoint write, fail the attempt as before. A failure preparing
the provider input (the joined encode, a duration probe, or opening the
encoded file) also falls back in the same attempt and logs
`DiarizationInputFailed`, which has no alarm. The final attempt reuses a saved
checkpoint when one exists but never calls the provider.
Where earlier text in this document says otherwise, this paragraph wins.

## Intent

A desktop recording captures two sources: the owner's microphone ("Me") and
system audio ("System/Other"). System audio is one mono mix of every remote
participant, so today the transcript shows a single "System/Other" block per
minute and the notes model is told speaker identities are unknown. A Discord
meeting gets attribution for free because each user has an audio stream. The
goal is for a desktop recording to say who said what among remote voices, well
enough that notes can attribute decisions and action items.

Deepgram was the starting hypothesis. Research showed it is the simplest and
has verified zero-retention terms, but it ranks low on diarization quality in
the one current multi-vendor table. The owner chose to measure Deepgram against
AssemblyAI on real desktop recordings before any provider is wired in.

## Goals

- Remote voices in a desktop recording appear as stable, anonymous
  "Speaker 1..N" turns for the whole recording.
- "Me" stays authoritative: it comes from the mic source, never from voice
  matching.
- The provider is chosen on evidence from our own loopback audio.
- A provider outage never loses a recording; it degrades to today's transcript.

## Non-goals (first release)

- Naming speakers, a rename UI, or inferring names from content.
- Recognising the same person across recordings (voiceprints, enrollment).
- Diarizing web uploads or Discord meetings.
- Any desktop client change.
- Moving the mic source to the new provider (decided after the bake-off).

## Anti-goals

- Shipping diarization that misattributes often enough to make notes wrong.
  A confident wrong name on an action item is worse than "System/Other".
- Sending audio to a provider that retains it or trains on it.
- Naming a subprocessor in the privacy policy and then switching.

## Constraints

Facts below were gathered by research agents and re-checked against primary
sources on 2026-11-27. Items marked unverified were not confirmed.

### Current pipeline

- Client (`apps/desktop`, Windows only): two fixed sources, `owner_mic` and
  `system_output`, each mono 48 kHz 32-bit float WAV in 60 s segments, capped
  at 2 h per source. No echo cancellation, no shared clock between sources.
  Alignment data is per-segment wall-clock `startedAt` and `endedAt`.
- Server (`src/services/personalMediaUploadProcessingService.ts`): each segment
  is normalized to mono 16 kHz 64k MP3 and sent to OpenAI with
  `response_format: "json"`, which returns text only. One segment becomes one
  `TranscriptSegment` whose speaker is the source label. System audio uses
  `userId = system:<uploadId>`.
- This path does not use `transcriptionService.ts`. No noise gate, vote, final
  pass, dictionary or transcription prompt runs on it.
- `processPersonalRecordingSegmentSource` already concatenates each source's
  segments into one file. A 2 h source is about 58 MB.
- Notes get a hard-coded roster ("Speaker identities may be unknown") and
  `attendees: "Uploader"`.
- Six readers (portal transcript, MCP, share payload, both notes-correction
  paths, export) render from the pre-rendered `payload.text`. The timeline
  reads `segments`, with event id `voice:<userId>:<startedAt>`.

### Providers

- Speaker ids are scoped to one request on every vendor. Stable labels across a
  recording therefore need one request per whole source, not per segment.
- Deepgram Nova-3 pre-recorded: $0.0043/min monolingual, $0.0052/min
  multilingual, diarization free. Enabled with `diarize_model` (`diarize` is
  deprecated). No speaker-count hint, no enrollment. Limits: 2 GB per file, 504
  after 10 minutes of processing. Audio is retained for training unless
  `mip_opt_out=true`, which is free and gives zero content retention.
  Processing time for a 2 h file is undocumented.
- AssemblyAI STT-3.7: about $0.23/h including diarization, supports
  speaker-count hints. Leads the current vendor-run table at 12.05% mean DER
  against Deepgram's 17.40%. That table is AssemblyAI's own, and whether it ran
  Deepgram's newer diarizer is unknown. Limits: 5 GB and about 10 h per file;
  documented processing speed implies one to two minutes for a 2 h file
  (estimate).
- AssemblyAI data terms differ from Deepgram's. There is no zero-retention
  option for pre-recorded audio. By default audio is deleted after 24 to 48
  hours and transcripts after 30 days; a retention setting can shorten this to
  one hour, and a delete endpoint exists. Opting out of model training is a
  dashboard toggle that requires a paid plan; free-credit accounts cannot opt
  out. Whether a pay-as-you-go account counts as paid is unverified. AssemblyAI
  also publishes a Biometric Data Addendum that reportedly covers diarization;
  it was not read and must be before any audio is sent.
- OpenAI: `gpt-4o-transcribe`, which this path pins, shuts down on 2027-02-26.
  Its replacement `gpt-transcribe` documents no timestamps and no diarization.
  A hybrid that aligns a diarizer's turns onto OpenAI's words is therefore not
  buildable. The diarizing provider must also supply the words for the source
  it diarizes.

### Repo rules that apply

- A new audio subprocessor is a privacy-policy change: summary, provider table,
  retention caveats, "Last updated" date and a What's New entry, live before
  the feature is on.
- Anything unattended in production ships with an alarm that emails, in the
  same PR.
- Terraform apply, secret values and merges stay with the owner.
- Real audio, transcripts and labels never enter this public repository.
- DynamoDB and stored S3 artifacts must stay readable.

## Approaches considered

All three diarize only the system source, with one request per source and
anonymous labels.

- **A. Additive.** Keep the OpenAI pass and run the provider afterwards,
  replacing the system source's lines. Smallest diff, but pays for the system
  source twice (about $1.03 per recorded hour against about $0.72 today) and
  builds on a model that is being retired.
- **B. Replace for the system source.** The provider supplies words and
  speakers for system audio; the existing per-segment path remains as the
  fallback. About $0.58 to $0.67 per recorded hour. Touches segment
  checkpointing.
- **C. Replace both sources, plus naming.** The provider also transcribes the
  mic so "Me" becomes real turns, and the owner can rename speakers. Best
  transcript, largest surface, built before quality is proven.

**Chosen: B, gated by a bake-off.** The owner picked the bake-off; B is the
recommended integration and is confirmed by approving this document. The mic
move and naming from C are deferred until the bake-off has numbers.

## Design

### Phase 0: bake-off (no product code)

**Question it answers:** does either provider attribute remote speech on real
desktop loopback audio well enough to improve notes, and which one?

**Prerequisites (owner actions).** Create the provider accounts and keys. For
AssemblyAI: read the Biometric Data Addendum, confirm the account can opt out
of training, turn the opt-out on, and set retention to the one-hour minimum.
If any of those cannot be done, AssemblyAI is dropped and Deepgram is judged
alone against the gates below.

**Corpus.** 8 to 12 freshly recorded Chronote Desktop sessions, 60 to 90
labelled minutes in total, with at least 4 sessions on headphones with 4 or
fewer remote speakers. Each clip is a whole recording directory as the desktop
app retains it locally: the per-source 60 s segment files plus `recording.json`
with per-segment `startedAt`, `endedAt` and `durationMillis`. Whole segments
are needed for the timing and bleed measurements; trimmed excerpts would not
support them. Coverage: 2, 3 and 5 or more remote speakers; headphones and open
speakers; two similar voices; a silence-heavy call; notification sounds. Plus
one unlabelled full 2 h recording for timeout and label-stability checks. Every
participant consents. Nothing is pulled from stored production recordings.
Audio, labels and results live in a local directory outside any git
repository.

**Labels.** Human-reviewed speaker turns with start time, end time and text.
The cheapest route is to correct one provider's output by hand, then use the
corrected file as the reference for both. That biases slightly toward the
provider whose output was corrected, so alternate which provider seeds each
clip.

**Candidates.**

- Deepgram `nova-3`, `diarize_model=latest`, `language=multi`,
  `mip_opt_out=true`.
- AssemblyAI STT-3.7 with speaker labels, run twice: with no speaker-count hint
  and with a hint range. Each transcript is deleted through the API once its
  response is saved.
- Baseline: what production does today, which is OpenAI on each 60 s segment
  separately, with the texts joined.

Both providers receive the same input the server would send: one mono 16 kHz
64k MP3 per source, built with the same concatenation method Phase 1 will use.
The mic source is also sent to both, without diarization, on 3 clips only. That
gives a mic word-accuracy number for the later OpenAI migration without
doubling the labelling work.

**Harness.** A throwaway script kept in the private `chronote-ops` repository,
not here. It calls each provider, saves raw responses, normalizes both to
`{ speaker, startMs, endMs, text }` turns, and scores with an established
scorer (meeteval for cpWER, pyannote.metrics for DER) run through `uv`. No
hand-rolled metric.

**Measurements.**

- cpWER (primary: it charges for wrong words and wrong speakers together).
- DER, WER against the reference, speaker-count error.
- Processing time per audio hour, and whether the 2 h source completes.
- Whether speaker labels stay consistent across the 2 h source: the owner
  listens to 10 evenly spaced one-minute windows and checks that each label
  still names the same voice.
- Cumulative timing error when mapping offsets in the concatenated file back
  to segment boundaries.
- Duplicate lines caused by remote voices bleeding into the mic on open
  speakers.
- Notes check: generate notes for each clip from the current transcript and
  from each diarized transcript, using the Phase 1 roster wording for the
  diarized ones. The script shuffles and strips the source of each set, and the
  owner ranks them without knowing which is which.

**Gates (proposed defaults, owner to confirm).** Gates 1 and 3 are computed on
words pooled across the qualifying clips, not per clip.

1. Speaker attribution cost: on headphone clips with 4 or fewer remote
   speakers, cpWER minus WER is at most 10 points. Both numbers come straight
   from the scorer; the gap is the share of errors caused by putting words on
   the wrong speaker.
2. Speaker count is within 1 of truth on every clip with 4 or fewer speakers.
3. WER on system audio is no more than 2 points absolute worse than the
   baseline.
4. The 2 h source returns in under 5 minutes and passes the label spot check.
5. Diarized notes are preferred on at least 70% of clips, rounded up.

**Decision rule.** Deepgram is chosen if it passes every gate and is within 5
cpWER points of AssemblyAI, because its privacy terms are already verified and
it was the original ask. Otherwise the better candidate with acceptable terms
is chosen. If neither passes, nothing ships and this document records why.

**Output.** A short results note in `chronote-ops` with the scores and the
decision, and a sanitized summary appended to this document.

### Phase 1: integration (after a provider passes)

**Flow.** In `processPersonalRecordingSegmentSource`, when the source kind is
`system_output` and the flag is on:

1. Download and normalize each segment as today, and skip the per-segment
   OpenAI call. The audio is needed for the playback mix even when the
   provider is skipped.
2. Look for the source checkpoint in S3. If present, build segments from it and
   skip the provider.
3. Otherwise build the provider input by decoding the segments and encoding
   once, so segment boundaries are exact cumulative sample counts. The existing
   stream-copy concatenation of separately encoded MP3s likely drifts by tens
   of milliseconds per segment (not measured), which would add up to seconds
   over 120 segments.
4. Send that file in one synchronous request from a new service file that owns
   the provider call, response parsing, turn building and time mapping. Pass
   the job's abort signal and set an explicit request timeout of 11 minutes:
   Node's default fetch timeout is 5 minutes, shorter than the provider's own
   limit. No callback endpoint and no presigned URL.
5. Group consecutive same-speaker words into turns. Map each turn to wall clock
   as the containing segment's `startedAt` plus the offset inside that segment,
   as a full ISO timestamp with milliseconds. Offsets inside a segment assume
   continuous samples; loopback silence may compress them, bounded to one
   segment.
6. Write the checkpoint, mark each system segment processed without writing a
   new per-segment transcript key so progress and final counts stay complete,
   then return one `TranscriptSegment` per turn. A segment that already has a
   key from an earlier per-segment attempt keeps it, and that key points at a
   genuine transcript of that segment, so the degraded path may reuse it or
   re-transcribe.

`owner_mic` is untouched and never diarized. A source uploaded as one whole
file (the legacy branch with no segments) stays undiarized.

**Stored shape.** No DynamoDB change and no new `TranscriptSegment` fields.
Per turn: `userId = system:<uploadId>:speaker-<n>`, `username` and
`displayName` set to "Speaker N" numbered by first appearance, and
`source: "desktop_recording"`. Distinct ids keep timeline event ids unique.
One new S3 object per system source holds the normalized turns plus provider,
model and request id, so retries do not re-bill. Its key must not depend on the
attempt number: artifact prefixes are per attempt, so the checkpoint lives at a
fixed key under the upload root, for example
`personal/<ownerUserId>/<uploadId>/diarization/<sourceId>.json`. Meeting data
deletion is a manual operator procedure, so the `chronote-ops` deletion runbook
must name this object. Existing artifacts load unchanged, and turning the flag
off needs no migration.

**Notes.** For diarized jobs the roster text says "Me" is the recording owner,
"Speaker N" are automatically separated anonymous voices that may be wrong, and
names must not be invented. This is a variable value, not a prompt file change.
Labels stay plain text and `stripUnknownMentions` still runs with empty id
sets. `generatePersonalUploadNotes` needs a new parameter to know the job was
diarized.

**Failure.** A transient provider error (5xx, 429, network error, timeout)
fails the attempt and the existing job retry runs. A terminal error (401, 402,
403, or a 400 on the audio) degrades at once: the system source runs today's
per-segment path and ships "System/Other". The final attempt (the third) does
not call the provider at all and goes straight to the per-segment path, so a
slow provider cannot stack a 10 minute wait on top of 120 OpenAI calls. The job
never fails because of diarization. A single speaker or zero words is not an
error.

**Kill switch.** One global registry flag, `transcription.diarization.enabled`,
default off, superadmin only, following the existing
`transcription.finalPass.enabled` entry. The personal path reads no registry
value today; it reads this one with an empty context, and treats an
unresolved value as off. The entry must not set `requiresExperimentalTag` or
`minTier`, which would force it off when there is no guild.

**Obligations, all in the integration PR.**

- Privacy policy: summary line, provider row, retention caveats, "Last updated"
  date, What's New entry. Live at least 7 days before the production flag
  flips.
- Zero retention hard-coded on every request, asserted by a unit test.
- Secret, following the optional `notion_client_secret` pattern. The OpenAI
  key touches six places and the new one needs the same: the secret resource,
  the execution-role policy list and the output map in `_infra/secrets.tf`; the
  container `secrets` block in `_infra/main.tf`; the deploy-role secret lists
  in `_infra/production-deployment.tf` and `_infra/sandbox-deployment.tf`; and
  `_infra/production-introduction.tf`. Plus an optional entry in
  `configService`. The owner sets the value and applies; then a backend
  deploy.
- Alarm: a log metric filter on one distinct token the service logs for
  rejection and degradation, with the SNS email action. No log line from the
  new service may contain any term the OpenAI alarm filter matches, including
  `status: 429`, which an inspected error object prints by default. Log the
  provider status under a different field name.
- Langfuse: a manual generation observation inside the existing personal
  upload trace with audio seconds, speaker count and request id. No audio
  attachment. No new PostHog event.
- Docs: the desktop page states that remote speakers appear as anonymous
  labels, labels can be wrong, and headphones prevent remote voices from
  duplicating under "Me". An ADR records the provider decision.
- Tests: turn building, numbering by first appearance, wall-clock mapping
  across a segment boundary, checkpoint reuse without a second call, final
  attempt degradation, and flag off producing today's output.

**Rollout.** Merge with the flag off. Sandbox dogfood on at least five
recordings including one of 2 h, plus a deliberately bad key to prove the alarm
emails. Then the production flag.

**Kill criteria.** Flip the flag off if more than 5% of desktop jobs degrade
over 7 days, a source of 2 h or less times out more than once, provider spend
passes the monthly ceiling without matching usage, the provider changes its
retention terms, or any report shows notes wrong because of misattribution.

### Deferred, with triggers

| Item                                                               | Add when                                                                                                  |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Mic source on the same provider                                    | The bake-off measures mic word accuracy; this is also the exit from `gpt-4o-transcribe` before 2027-02-26 |
| Speaker rename                                                     | Users ask; needs `payload.text` re-rendered and a notes-correction handoff                                |
| Cross-recording identity                                           | Never without a consent and privacy design                                                                |
| Async callbacks or chunk stitching                                 | The 2 h source misses the timeout gate                                                                    |
| Bleed de-duplication                                               | The measured duplicate rate is material                                                                   |
| Client changes (echo cancellation, silence padding, clock offsets) | Timing or bleed measurements show they are the bottleneck                                                 |
| Diarizing web uploads                                              | Desktop proves out                                                                                        |

## Calls made by the author, for the owner to check

- Approach B over A and C.
- cpWER as the primary metric, and the five gate thresholds.
- The 5-point tie-break in Deepgram's favour.
- The harness lives in `chronote-ops`; audio stays outside any repository.
- Multilingual mode for Deepgram, matching the path's language auto-detect.
- Seven days of privacy notice before production enablement.
- Sandbox dogfood with no per-user allowlist.
- Gate 1 defined as cpWER minus WER, pooled, so no custom metric is needed.
- The baseline is today's per-segment OpenAI output, not OpenAI on the
  concatenated file.
- Mic word accuracy measured on 3 clips only.
- The final attempt skips the provider instead of trying it and falling back.
- The provider input is encoded once for exact boundaries, at the cost of one
  extra ffmpeg pass per system source.

## Open questions for the owner

1. Decided 2026-11-27: AssemblyAI's non-zero retention is acceptable for
   production, so both providers stay in the bake-off. If AssemblyAI wins, the
   conditions are training opted out, one-hour retention, a delete call after
   every job, and the retention stated in the privacy policy.
2. Accounts, keys and spend are yours to create and approve. Deepgram's $200
   credit covers its side. AssemblyAI likely needs a paid plan before training
   can be switched off; the audio involved costs under $5. Default: you create
   both and add the keys to a local env file the script reads.
3. Is "ship nothing" acceptable if neither provider passes? Default: yes.
4. May bake-off audio come from real calls with consent from every
   participant, or only staged calls? Default: real calls with explicit
   consent.
5. Who labels the clips? Default: the owner corrects provider output by hand,
   about two to three hours for 60 to 90 minutes of audio (estimate).
6. Monthly provider spend ceiling for the kill criterion? Default: $25.
7. Do existing desktop recordings get re-processed? Default: no, new recordings
   only.

## Separate, mandatory work this exposed

The personal upload path and the Discord path both resolve
`gpt-4o-transcribe`, the only allowed transcription option in
`src/config/modelChoices.ts`, and it shuts down on 2027-02-26. Saved model
snapshots in DynamoDB keep the old name. That migration needs its own design.
The
bake-off's word-accuracy numbers on mic and system audio are an input to it.

## Pre-integration check result (2026-12-08)

Deepgram `nova-3` with `diarize_model=latest` (resolved to v2),
`language=multi` and `mip_opt_out=true`, run once per system source on five of
the owner's own stored desktop recordings. Fresh captures were not needed: the
per-source segment audio is retained in production storage.

| System audio | Deepgram response time | Speakers found | Stream-copy drift |
| ------------ | ---------------------- | -------------- | ----------------- |
| 34.9 min     | 5.0 s                  | 4              | 2.9 s             |
| 36.7 min     | 4.7 s                  | 2              | 3.1 s             |
| 49.8 min     | 7.2 s                  | 4              | 4.2 s             |
| 88.0 min     | 19.2 s                 | 2              | 7.4 s             |
| 114.0 min    | 11.9 s                 | 3              | 9.6 s             |

- **Timeout check: passed.** The longest source, close to the 2 h cap, returned
  in about 12 seconds against a 10 minute limit. One synchronous request per
  source is the right shape; no callback or chunk stitching is needed.
- **Drift confirmed.** Joining separately encoded segments by stream copy, as
  the server does today, drifts by roughly 5 seconds per hour. The integration
  must build the provider input with a single encode, as designed.
- **Sparse system segments confirmed.** One recording had 109 mic segments and
  88 system segments, so segment position cannot be used to pair sources.
- **Language tagging.** In multilingual mode a small number of words in one
  English recording were tagged as another language. Worth watching; English
  only mode is the fallback.
- **Speaker label quality: passed.** The owner judged the speaker labels good
  enough to help on 2026-12-08. Several recordings put most words on one
  speaker, which is correct only if one person did most of the talking.
