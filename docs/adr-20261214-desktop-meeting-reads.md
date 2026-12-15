# ADR-20261214: Reading and managing meetings in Chronote Desktop

Status: Proposed

Date: 2026-12-14

Owners: Chronote Desktop and meeting services

## Context

A Windows user should be able to find a meeting, follow a Discord transcript
and read finished notes without losing control of an active personal recording.
Membership and artifact settings can change between opening the list and
requesting a transcript. A reloaded window can also outlive the recording
screen that started an upload.

## Decision

Keep capture, upload and OAuth credentials in Tauri. The renderer requests
one of five reads through `read_desktop_meetings`. The native command matches
the signed-in account and sends a bearer token to `POST /api/desktop/meetings`.
The endpoint requires `meetings:read`, derives the actor from the token, and
does not accept a browser session or a user ID in the request body.

Only the current browser approval may update the signed-in session. Bind
cancellation to the request that opened the browser. Canceling, replacing
the request or restoring the window drops the outstanding wait. The
five-minute callback deadline includes reading the browser response.
Keep existing grants when approval ends without a new session.

- `browse` returns a cursor and accessible meeting summaries from the shared
  browse service. The first page includes available servers.
- `search` uses the same retained notes search and access checks as an
  unrestricted user token. Desktop supplies a workspace, never a list of
  authorized servers. Show this action only if the server has its meeting
  index enabled and configured. Require an explicit request for each page
  since it can send the search words to a provider. Limit the rate per
  signed-in account. Return bounded excerpts, coverage and a signed cursor.
  Read the meeting again when someone selects a result.
- `detail` returns notes, participants, capture warnings and current artifact
  availability after checking access to that meeting. Only a personal
  meeting owner gets counts of distinct people and servers on the sharing
  list. Reading the list of recipients needs separate owner approval.
- `transcript` checks meeting and transcript access again before reading
  stored artifacts. It projects timeline text and speaker labels. Chapters
  require audio access as well. Return their positions on the recording clock
  and the audio start offset only when chapters are available. Match them to
  the first recorded speech in each row with the shared portal helper.
- `live` requests the current Discord transcript from the meeting owner.
  Results must match both the requested server and meeting. Queue metadata
  stays on the server.

Responses use `private, no-store`. The client keeps meeting data in memory,
clears it on account changes and handles denial without disabling recording.
Authenticated meeting reads have a separate request limit so browsing cannot
exhaust the upload allowance.

Expose `actionsAvailable` on supported pages and details. Older servers keep
their portal links. The native `desktop_action` command accepts only the
four named routes, checks the account and uses separate grants on top of
`meetings:read`. Granting access never sends a question or applies a change.

- Ask requires `ask:write`. Check membership and Ask settings for every
  call. Check selected meetings against the same account before starting
  a question. Continue only the owner's private, unarchived chats. Reuse
  the request ID to retrieve progress or stop the reply. Keep drafts in
  the signed-in workspace and never replay a question on reconnect.
  Message timestamps link to the portal using the current list and existing
  permissions. Rate only a saved answer in the requester's own unarchived
  conversation. Store feedback through the shared service. Keep the
  comment and answer text out of analytics and the response.
  For text and JSON exports, read the owner's thread again, compare its
  revision, and use the native file picker with both grants. Omit drafts,
  feedback and internal summaries.
- Sharing an Ask chat requires `ask_shares:write` as well. Apply the Ask
  policy and check that the sources may be shared. Write the reviewed
  conversation and its share record together. The portal URL is stable
  across revocation and later sharing.
- Meeting sharing requires `meeting_shares:write`. Keep personal grants
  owner-only and preserve retained roles. Compare the previous grant
  list or link ID when writing. Server links use the meeting policy,
  access version and existing channel checks. Public access requires
  explicit confirmation in both sharing flows.
- Corrections require `notes_corrections:write`. Use the shared proposal,
  versioned note save and delivery services. Bind a Desktop proposal to
  the surface, requester, meeting, notes version and access version.
  Recheck access after generation and before writing. Keep transcript
  excerpts and dictionary teaching material out of Desktop responses.
  Return only the update status and desired revision for Discord delivery.
  Refresh the meeting to check that revision without submitting another edit.

A separate playback request needs both `meetings:read` and explicit
`audio:read` consent. Normal sign-in leaves audio out. Before signing a
request to play a recording, check current meeting access and audio policy.
Keep the signed URL in the native process. The player receives an opaque
identifier, a start offset and bounded ranges of audio. Limit each response
to one MiB and refresh access for a new range after 90 seconds. Do not send
the bearer token to storage. Keep audio permissions independent from
transcript permissions. The player is unavailable during capture. Discard
the native grant when the player closes or the main window reloads.

Saving a copy uses fresh meeting reads. Include transcript events only
when requested and authorized. Project the saved fields explicitly.
Exclude audio grants and storage addresses. Use the native Windows
save dialog to select a destination and refuse to overwrite an existing
file. Chronote cannot revoke a copy someone has saved on their computer.

The native recorder owns the title and tags from the start of a recording.
An explicit change must match the active start time. Write the replacement
manifest before updating the in-memory copy. Restore the saved fields with
the recording status, and read them from the manifest at submission. A
reloaded window or a failed edit cannot erase them when the user stops.

Only show a new Record action after the native status check succeeds. While
stopping capture, wait for `recording-sources-stopped` with the current
start time before showing that both inputs stopped. That event carries no
audio or meeting content. The upload result separately confirms receipt.

While submitting or retrying a recording, the native process excludes
recovery and deletion from that work. A reloaded window can reconnect to the
current upload using an in-memory receipt. Only refresh the matching receipt.
Keep a finished meeting's link even if an earlier status arrives late.
A new recording or account change clears the receipt. Manifest writes replace the previous file after a full
write to a temporary file in the same directory.

When a pending upload survives a process exit, the local manifest records
whether every segment reached the submitted state. Submitted files can be
cleaned up. Otherwise retry uses the original upload ID and sends only
missing segments. Transport failures omit the request address from local
error messages. The saved files view also omits raw errors from old drafts.

For a recording interrupted during capture, check the next unfinished WAV
for each source. Windows already flushes its header during capture. Copy
only the sample count committed in that header to a new segment. Ignore
extra bytes and reject unsupported formats, truncated audio and durations
over the remaining source limit. Preserve the original during recovery.
If a part could not be recovered, leave the local files for review even
after a successful submission. A paused draft stays paused.

Write a per-recording hash of the recording ID, API base URL and signed-in
user ID to new local manifests. Compare it before showing or repairing a
recording and again before acting on it. Keep both the marker and the
original identity out of the saved recordings response. When the marker
is absent, show the current account and service for explicit confirmation
on each retry. Verify that the account still matches the signed-in session
at submission. This prevents accidental transfers through the app. Files
on disk remain subject to the Windows user's file permissions.

For a recording folder without readable details, report only the folder
identity, location and modification time. A missing manifest needs a
recording file or segment directory. Exclude active captures. Check the
folder ID, format and status before repair or migration, and read the
manifest again before retry or deletion. Offer only folder inspection
when the app cannot confirm the recording. A scan that times out must
leave a refresh action available.

Use the existing personal upload service and `personal_uploads:write` for
saved media. Native code retains the open file and the pending upload
receipt in memory. Only an explicit confirmation sends a selected file.
The original stays in place. If confirmation fails, retry checks the same
upload before considering another transfer.

Require a separate browser grant for `personal_meetings:write` on the same
account. The native client sends the displayed revision and a single action
to `POST /api/desktop/meetings/edit`. This route also requires `meetings:read`.
It only accepts the owner's finished personal meetings without a Discord
publication. Use the existing archive service for archive and restore.
For tags, the existing tag service also accepts the displayed list. Check
it alongside the access version in one conditional write. Missing and
empty lists both mean no tags. A tag edit leaves notes history intact.
For renames and manual notes, repeat the ownership and revision checks on
the strong read used by the conditional content write. Keep the portal's
notes history, size limit and configured Notion sync. If a save response
is lost, keep the draft available to copy and require a fresh read before
another save. An automatic retry could append the same notes twice.

Accept user-selected text in a draft. The edit request can include the
portal's optional `sourceName` and `sourceUrl` fields on notes changes.
Only submit the text and user-entered source when the owner chooses to save.
Keep local file paths and names out of the request.

Offer live personal captions only when requested during an active recording.
The Windows recognizer takes short, in-memory copies of samples after
the WAV writer accepts them. Each track has its own worker and bounded
queue. Never wait for the recognizer on a capture or upload thread. If a worker falls behind,
discard the excess preview audio and show the gap. Keep only recent lines
for a window reload. Neither the manifest nor the server receives this
draft. Clearing it leaves the current recording alone.

## Consequences

The browser handles account approval, direct edits to Discord meeting
details and server administration. A server without the reader endpoint
can still accept uploads through the existing recording API. The ordinary
portal link remains available. A copied meeting link grants no new access.

Live Discord reads use the existing command queue and can lag the portal's
event stream. A failed live lookup triggers a fresh access and status
check. Live status checks and note processing have separate deadlines.
Personal recordings have an input monitor and get their final
transcript after upload. The local draft requires the installed Microsoft
English (US) desktop recognizer and labels only the two inputs. The final
transcript can have different words and speaker labels. No live personal
audio goes to another provider for captions.

## Alternatives Considered

- Passing the Desktop bearer token to the webview would put a reusable
  credential in the same process as rendered meeting content.
- Keeping a local meeting cache would require offline retention rules and
  invalidation for lost access. The recorder only needs local audio files
  and their manifests to recover interrupted uploads.
- Treating in-flight files as failed after a window reload would let recovery
  race the native submitter. The native process already knows which task owns
  the files.

## Notes

The stored meeting schema is unchanged. Version 2 recording manifests
accept the optional local field `accountMarker`. Existing version 1 and 2
recordings without it still open.
The offline example uses synthetic meetings and captions. See
[Desktop productization](desktop-productization.md) for release verification
and [Desktop diarization](adr-20261208-desktop-diarization-deepgram.md) for
post-recording speaker separation.
