# Audio Pipeline

This document summarizes how audio flows through the bot, which files we create,
and how we recover when mixing fails.

## Audio flow overview

1. Discord voice receiver yields Opus packets for each user.
2. We decode Opus to PCM and write it to:
   - The live combined MP3 stream.
   - Per-speaker PCM tracks built at snippet boundaries.
3. At meeting end we attempt to produce a mixed MP3 from the speaker tracks.
4. If mixing fails or no usable speaker tracks exist, we fall back to the combined MP3.

## DAVE decryption during voice resume

We patch `@discordjs/voice` 0.19.2 with the existing `patch-package` postinstall.
During a voice WebSocket resume, its connection becomes `Connecting` while the
networking state is `Resuming` and retains the UDP socket and DAVE session. The
unpatched receiver only invokes DAVE decryption when the connection is `Ready`,
so encrypted media can reach the Opus decoder during this interval.

The patch permits decryption in `Connecting` as well as `Ready`, still requiring
the networking state to be `Ready` or `Resuming`. It covers both CommonJS and ESM
entry points. The synthetic regression in `test/audio/daveResume.test.js` exercises
the installed receiver and state machine with fake sockets and a stub DAVE
decryptor, then checks that plaintext reaches a real Opus decoder before, during,
and after resume. It does not test DAVE cryptography or establish the cause of
production incidents. Keep the failure-only probe until production evidence can
confirm the effect, and remove this patch when a verified upstream release fixes
the same path.

Discord can negotiate AES-GCM or XChaCha20-Poly1305 for the voice transport.
The receiver waits up to five seconds for the shared encryption provider to
initialize. It selects XChaCha20-Poly1305 only when the default export of
`libsodium-wrappers` is ready. AES-GCM can proceed independently. A closed
or replaced socket cannot resume the handshake.
A datagram too short to hold the declared RTP header, authentication tag and
nonce suffix cannot authenticate. The receiver ignores it without starting
a speaker or closing an existing subscription. The stop summary counts it
in `rtpShortDatagrams` only if it has a complete fixed RTP header, claims
Opus and matches an active subscription. This unverified count cannot
establish a sender, a DAVE drop or a duration.

After transport authentication, the receiver removes RTP extensions and
padding before sending media to DAVE. If these account for the entire
payload, the receiver counts the packet in `rtpNonMediaPackets`. Declared
lengths that exceed the payload count separately in `rtpInvalidLengthPackets`.
Neither category establishes a DAVE rejection or a duration. The DAVE ceiling
excludes both. Any invalid length or short datagram raises the single stop
summary to warning level, even with a zero DAVE ceiling. The
`belowWarningThreshold` flag applies only to that ceiling. Empty packets alone
stay informational. These counters cannot establish missing speech and do not
change the transcript status on their own.

DAVE rejects frames that fail the protocol frame check when passthrough is
disabled. That check runs before any key is tried. These rejects still count
toward the loss ceiling and the next authenticated streak break. They cannot
trigger a group reset or clear evidence of failed authentication. Other decrypt
failures still count toward recovery. During `Resuming`, recovery waits for an
eligible failure after the gateway returns to `Ready`, when the receiver can send
the invalidation and key package. A successful decrypt clears both counts.

Run the focused regression with
`yarn test --runInBand --runTestsByPath test/audio/daveResume.test.js --coverage=false`.

## Checkpoint audio timing

The worker can publish up to eight adjacent transcript updates in a single
checkpoint when they are already queued. Each update retains its own verified
object. The worker never waits to fill a batch, skips an older audio piece,
or resets the age of unconfirmed audio. A failed batch stays queued in its
original order until the manifest is confirmed or capture stops.

The worker places consecutive decoded audio together when the RTP stream and
sequence agree and the timestamp advances by the previous frame's sample count.
A delay beyond the frame duration plus 60 ms initially leaves a pause. The
worker can remove it only from an open piece, after the next continuous run
accounts for the entire gap on both the packet arrival and decoder clocks.
The delayed packet must arrive within one second of its predecessor. The run
must catch up within one second of that packet. Capture never waits for it.

A talkspurt marker, missing packet, stream change or clock discontinuity breaks
the run. Closing the piece seals the timing. The worker keeps the original
observations and records any correction in `maxCursorAdjustmentMs`. Exact
wall-clock alignment remains unknown after a correction. RTP headers stay in
memory.

When a checkpoint capture exists, the stop summary includes `checkpointRtpTiming`.
`candidates` counts eligible delays, `correctedGaps` counts the ones that caught
up in time, and `correctedMs` totals the removed pauses. These counters describe
timing decisions during capture. They cannot measure lost speech or confirm
publication. See the [timing decision](adr-20261214-checkpoint-audio-timing.md).

The capture-stop DAVE summary separates decrypt drops by receiver phase and
counts decrypt-triggered resets and packets rejected while waiting after such a
reset. `authenticatedReadyStreakBreaks` counts authenticated packets that clear a
failure streak while the receiver is Ready and decode successfully during active
capture. The streak may have started before Ready. A zero count cannot rule out
recovery. A packet can clear the streak but fail to decode or arrive after the
worker loses ownership. These meeting-level counts cannot identify a speaker
or measure lost speech.

## File types and naming

All files live under `tmp/meetings/m/<meetingId>/`.

### Live combined MP3

- Path: `recording.mp3`
- Produced continuously during the meeting by piping decoded PCM into ffmpeg.
- Used when mixing is unavailable.

### Per-speaker PCM tracks

- Path: `t/t_<userId>.pcm`
- Each track is a time aligned PCM stream for a single speaker.
- Used for meeting end mixing.

### Mixed MP3 (preferred)

- Path: `recording_mixed.mp3`
- Built at meeting end with a single ffmpeg `amix` across speaker tracks.
- Preferred output when at least one speaker track is present.

### Split chunks for uploads

- Path: `c/c_<index>.mp3`
- Created only when an output MP3 exceeds the Discord upload limit.

## Cleanup

- We delete temporary files after uploads and when the meeting finishes.
- The meeting temp directory is removed at the end of the flow.
