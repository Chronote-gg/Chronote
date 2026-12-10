# ADR-20261208: Desktop Diarization with Deepgram

Status: Accepted  
Date: 2026-12-08  
Owners: Transcription pipeline

## Context

Chronote Desktop records two sources: the microphone and system audio. System
audio mixes every remote participant into one stream, so the transcript gave
all of them a single label and notes could not attribute decisions or action
items. The OpenAI transcription model on this path returns no word or segment
timestamps, so a separate diarizer has nothing to align its speaker turns to.

## Decision

- Deepgram `nova-3` supplies both the words and the speakers for the
  `system_output` source. Every request sends `diarize_model=latest`,
  `language=multi`, `smart_format=true` and `mip_opt_out=true`.
- One request per source. The original segment uploads are decoded in a
  single encode so provider offsets share one sample clock, then mapped back
  to wall-clock time per segment.
- Speakers are anonymous: `Speaker 1`, `Speaker 2` and so on, consistent only
  within one recording. The notes prompt is told the labels may be wrong and
  names are unknown.
- The global flag `transcription.diarization.enabled` defaults off and has no
  effect without `DEEPGRAM_API_KEY`.
- Any Deepgram failure (rejection, 5xx, 429, timeout or unreadable body)
  falls back to the existing per-segment OpenAI path for that source in the
  same attempt, so a Deepgram outage does not spend the recording's retries.
  Only Deepgram request failures log the `DeepgramDiarizationFailed` alarm
  token, with a `causeClass` naming the underlying error class. A response
  whose words carry no speaker labels counts as a Deepgram fault, with
  `causeClass` `MissingSpeakerLabelsError`, because no single recording's
  audio can cause it.
- A failure building the provider input from the originals (encode, probe,
  opening the file, or a Deepgram duration more than 5 seconds short of the
  probed total) also falls back in the same attempt, because the
  per-segment path does not read the originals that way. It logs
  `DiarizationInputFailed`, which has no alarm.
- Failures the per-segment path shares, such as a segment download or the
  checkpoint write, fail the attempt as before.
- The result is checkpointed in S3 so a retried attempt does not pay twice.
  The coverage check runs first, so a short result is never frozen.
  The final attempt never calls Deepgram: it reuses a saved checkpoint when one
  exists and otherwise uses the per-segment path.

## Consequences

- A second audio provider, with its own key, balance, outage modes and a
  failure alarm (`DeepgramDiarizationFailed`).
- Speaker labels can be wrong, and notes may attribute a statement to the
  wrong label.
- No identity across recordings: `Speaker 1` in one recording is unrelated to
  `Speaker 1` in the next.
- The microphone source is unchanged and stays in 60 second blocks attributed
  to the recording owner.
- The diarization checkpoint stores transcript text outside the `attempt-N/`
  prefixes with no lifecycle expiry, so deleting a recording must remove the
  whole `personal/<ownerUserId>/<uploadId>/` prefix (see
  `docs/audio-transcription.md`).

## Alternatives Considered

- AssemblyAI. A vendor-run benchmark ranked it ahead on diarization, but its
  retention is non-zero by default and it was not evaluated here.
- Aligning a standalone diarizer onto OpenAI text. OpenAI returns no
  timestamps on this path, so there is nothing to align to.
- Diarizing each 60 second segment. Speaker ids are scoped to one request, so
  labels would not carry across segments.

## Notes

The pre-integration check (2026-12-08, five stored recordings, 35 to 114
minutes of system audio) returned in 4.7 to 19.2 seconds per source against
Deepgram's 10 minute limit. Joining separately encoded segments by stream copy
drifted 2.9 to 9.6 seconds, roughly 5 seconds per hour, which is why the
provider input uses a single encode. The owner judged the speaker labels good
enough to help. Details are in
`docs/superpowers/specs/2026-11-27-desktop-diarization-design.md`.
