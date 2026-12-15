# ADR-20261214: Publish queued transcript updates together

Status: Accepted

Date: 2026-12-14

Owners: Recording capture

## Context

Audio and transcript updates share an ordered queue. Each publication verifies
the saved index and publishes a new one. Repeating that work for every short
transcript update can leave audio behind the queue's age limit even while
storage continues to confirm writes.

## Decision

Publish up to eight consecutive transcript deltas in one manifest revision.
Take only updates already at the front of the queue. Do not wait for a full
batch. A retry keeps the same members and order. Each delta retains its own
sequence, object, checksum and verification.

## Consequences

The worker can clear a backlog with fewer index writes. A failed batch stays
unconfirmed as a unit, including earlier deltas in that batch. The previous
confirmed index remains the recovery point. The queue keeps the original
arrival times, byte budget and interruption deadline.

## Alternatives Considered

A longer deadline increases the amount of audio at risk. Dropping earlier
deltas would discard evidence needed by the finisher. Prioritizing audio
over older entries could change the order in which recovery sees updates.

## Notes

Audio pieces and replaceable context snapshots still publish individually.
The [audio pipeline](audio-pipeline.md) describes the checkpoint timing.
