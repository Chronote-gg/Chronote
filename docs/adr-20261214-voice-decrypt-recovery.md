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
empty payloads and impossible declared lengths separately. A non-protocol
frame rejected with passthrough disabled counts toward the warning ceiling
but leaves the recovery counter unchanged. Other decryption failures still
advance that counter when recovery is eligible. The gateway controls any
change in protocol version.

## Consequences

A valid encrypted packet can be decoded immediately after a burst of
non-protocol packets. If a sender transmits only non-protocol data, those
packets remain unavailable. Their duration is unknown and the recording
can still carry a warning.

## Alternatives Considered

A timed reset on sustained frame rejections would also interrupt other
speakers. [Invalidating a group](https://daveprotocol.com/#recovery-from-invalid-commit-or-welcome)
removes and re-adds the member. It cannot request a replay of a missed
downgrade. Raising the failure limit delays recovery when keys really do fail.
Enabling passthrough would accept media outside the negotiated policy.

## Notes

In a three-member native test, the previous receiver reset after 37
unframed packets. While waiting for a welcome it missed all 50 subsequent
encrypted frames from another member. The current receiver rejects all 400
unframed packets in the test and authenticates the other member's 50 frames.
It still honors an explicitly negotiated transition.

The [audio pipeline](audio-pipeline.md) describes the capture counters.
The native receiver checks [DAVE framing](https://daveprotocol.com/#protocol-frame-check)
before trying its keys.
