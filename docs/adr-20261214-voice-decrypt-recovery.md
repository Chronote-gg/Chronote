# ADR-20261214: Preserve the voice session after non-protocol packets

Status: Accepted

Date: 2026-12-14

Owners: Audio pipeline

## Context

Resetting a working DAVE group can interrupt every speaker while the receiver
waits for a new welcome. A burst of rejected frames could trigger that reset
even when the native receiver never tried a key.

## Decision

Wait up to five seconds for sodium to initialize before selecting
XChaCha20-Poly1305. Reject truncated envelopes before dispatch to a speaker.
After transport authentication, remove RTP extensions and padding. Count
empty payloads and impossible declared lengths separately. When the native frame check rejects a
non-protocol packet because passthrough is disabled, keep rejecting and
counting it, but leave the recovery counter unchanged. Other decryption
failures still advance that counter when recovery is eligible.

## Consequences

A valid encrypted packet can be decoded immediately after a burst of
non-protocol packets. If a sender transmits only non-protocol data, those
packets remain unavailable. Their duration is unknown and the recording
can still carry a warning.

## Alternatives Considered

Raising the failure limit delays recovery when keys really do fail.
Enabling passthrough would accept media outside the negotiated policy.

## Notes

The [audio pipeline](audio-pipeline.md) describes the capture counters.
The native receiver checks [DAVE framing](https://daveprotocol.com/#protocol-frame-check)
before trying its keys.
