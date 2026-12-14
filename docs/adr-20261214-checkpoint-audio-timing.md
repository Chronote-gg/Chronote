# ADR-20261214: Keep delayed speech together in recording checkpoints

Status: Accepted

Date: 2026-12-14

Owners: Recording capture

## Context

A burst of late packets can put silence between consecutive samples even
when every frame reached the decoder. Dropping all observed pauses would
also shorten genuine breaks in conversation.

## Decision

Keep the pause until a continuous run on the same RTP stream accounts for
the full delay in both packet arrival and decoded audio. Bound each check
to one second. Adjust only the open piece and preserve its original observed
times. Keep the existing capture and publication deadlines.

## Consequences

The recording can play continuous speech without an extra pause. Timings
remain estimates. Ambiguous gaps and gaps already sealed into a checkpoint
remain audible. The adjustment changes no PCM bytes or transcript byte ranges.

## Alternatives Considered

Using only decoder output times would mistake a local decoder backlog for a
network burst. Rewriting earlier pieces would invalidate confirmed checksums.

## Notes

The [audio pipeline](audio-pipeline.md#checkpoint-audio-timing) defines the
eligibility rules and aggregate counters.
