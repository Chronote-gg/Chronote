# Speaker editing: name, merge and re-attribute speakers in a transcript

- **Status:** Draft, awaiting owner decisions (see "Decisions for the owner")
- **Date:** 2026-12-08
- **Depends on:** PR 704 (desktop diarization, `desktop-diarization` branch), which produces the `Speaker N` segments this feature edits. Build after it merges.
- **Code facts verified against:** `master` at `d03bbf6b` and `origin/desktop-diarization`. Line numbers drift; function names are the anchor.

## Intent

Diarization labels the remote voices in a desktop recording as anonymous `Speaker 1..N`. The owner of the recording knows who those people are and can hear when the labels are wrong. This feature lets them fix it by hand:

1. **Name** a speaker ("Speaker 2" becomes "Dana").
2. **Merge** two speakers that are the same person ("everything Speaker 5 said was Dana").
3. **Re-attribute** one line to a different person.

It is the first step toward automatic labelling by voiceprint, and it deliberately stops short of it. Naming is typing text next to a line. It involves no audio analysis and no identity that outlives the recording. The data model leaves a marked place where a voiceprint system would attach later.

## Goals

- The owner can name, merge and re-attribute speakers in the portal transcript, and every reader of the transcript (timeline, export, share page, search, Ask, MCP) shows the result.
- Every edit is reversible. The diarized original is never lost.
- Notes can be brought in line with the new names through the existing correction flow, with a diff the owner approves.
- One data model that describes speakers in both Discord meetings and desktop recordings.

## Non-goals

- Voiceprints, enrollment, automatic recognition, or any cross-recording identity.
- Splitting one line into two (a diarized turn that contains two voices). Re-attribution moves a whole line.
- Editing the words of the transcript.
- A reusable list of known people (unless the owner picks option B in decision 2).
- Editing in the Chronote Desktop app. It has no transcript view and opens the portal.

## Anti-goals

- A named speaker must never gain access to anything. Speaker names stay out of `participants` and `attendees`, which grant guild access and write user-index rows (`resolveMeetingIndexUserIds`, `isRecordedMeetingAttendee`).
- No edit may make the original attribution unrecoverable.
- No speaker name in logs, metrics, analytics events, PR text or issue text.
- Nothing here computes, stores or compares a feature of anyone's voice.

## What applies where

Attribution has two different sources, and the editing rules follow from that.

|                              | Discord meeting                                          | Desktop recording, owner microphone              | Desktop recording, diarized remote voices                          |
| ---------------------------- | -------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------ |
| Where attribution comes from | Capture is per Discord user. `userId` is the Discord id. | The recording's owner. `userId` is the owner id. | Deepgram diarization. `userId` is `system:<uploadId>:speaker-<n>`. |
| Name                         | Discord nickname snapshot. Locked.                       | "Me". Locked.                                    | Editable.                                                          |
| Merge                        | Not offered. Two Discord accounts are two identities.    | Can be a merge target.                           | Offered.                                                           |
| Re-attribute a line          | Not offered in v1.                                       | Can be a target.                                 | Offered.                                                           |

In short: a speaker whose key starts with `system:` came from a machine guess and is editable. A speaker identified by an account is locked. The same structure describes both, so if the owner later wants display-name overrides on Discord meetings (decision 1), it is a rule change and extra rendering work, not a second model.

## Constraints found in the code

- **Readers use pre-rendered text.** Every reader of the stored transcript except the timeline reads its `text` field: portal detail, export, share page, MCP `get_meeting_transcript`, search projection, Ask passages, both notes-correction paths. Any edit has to change `text` as well as `segments`.
- **Desktop `text` can be re-rendered; guild `text` cannot.** Desktop text is `formatTranscriptLine` over the segments. Guild text uses a different label format (`Nick (@handle)`), carries a notice header, and is LLM-cleaned when premium cleanup is on, while segments hold the raw text. This is the main reason Discord meetings stay out of v1.
- **Segments have no stable id.** The timeline builds `voice:<userId>:<startedAt>`, which changes when the speaker changes and can collide after a merge.
- **Replacing a transcript has one precedent.** Processing retry writes a new immutable object (`storeRetryTranscript`, `IfNoneMatch`) and swaps `transcriptS3Key`. The swap re-projects search by itself (the key is in `meetingSearchSourceRevision`), makes Ask and search locators fail cleanly with `source_changed`, invalidates chapters (`verifiedMeetingChapters` compares keys), and silently shifts MCP paging offsets.
- **Rewriting an object under the same key is invisible to search**, because projection is triggered by the DynamoDB stream. Every edit must change the row.
- **Notes are stored once, with names in the text.** They have versioning and audit already: `notesVersion`, `notesHistory[]`, `suggestionsHistory[]`, and `updateMeeting` with a `notesEdit` check.
- **Personal recordings publish nothing to Discord.** Their update policy is `unpublished`, they have no chapters, and their `participants` hold only a synthetic "Me".
- **DynamoDB compatibility comes first.** Everything here is additive: one optional attribute on the meeting row, one optional field on a segment.

## Approaches

**A. Overlay at read time.** Store the edits on the meeting row and leave the transcript object alone; every reader applies the edits as it reads. Undo is trivial and the original is untouched. Rejected: about ten readers consume `text` in different services, the search projection and MCP paging would each need the overlay, and one missed reader shows stale names forever.

**B. Rewrite on every edit.** Each edit loads the current transcript, changes it, writes a new object and swaps the key, as the retry path does. Readers need no change. Rejected as the primary design: the current state becomes the product of a chain of rewrites, undo needs a history of keys, a merge cannot be told apart from many re-attributions afterwards, and there is no clean record of which machine speaker became which person, which is the record a voiceprint system needs.

**C. Edits as data, transcript as a derived object (recommended).** The diarized transcript object is the immutable base. The edits live on the meeting row as a small structure. On each edit the server re-derives the full transcript from base plus edits, writes it to a new key and swaps `transcriptS3Key`. Readers need no change, as in B. Undo and reset are edits to the small structure, as in A. The mapping from machine speaker to named person is explicit and durable.

The cost of C over B is one pure function (base plus edits gives transcript) and the rule that the base is never rewritten. It is the recommendation.

## Design

### Data model

One optional attribute on the `MeetingHistory` row:

```ts
speakerEdits?: {
  revision: number;            // +1 per accepted edit, used for the conditional write
  baseTranscriptKey: string;   // the diarized original; never rewritten or deleted
  speakers: Record<string, {   // key: a diarized key, or "manual:<n>" for a person the owner added
    name?: string;             // absent means the machine label ("Speaker 2")
    mergedInto?: string;       // key of the surviving speaker
  }>;
  lines: Record<string, string>; // segmentId -> speaker key, for single-line re-attribution
  updatedBy: string;
  updatedAt: string;
};
```

Rules:

- **Resolution order for a line:** its entry in `lines`, else its diarized speaker; then follow `mergedInto` once; then the speaker's `name`, else its machine label.
- **Merges are stored flat.** Merging X into Y when Z already merges into X rewrites Z to point at Y. A merge target cannot itself be merged away without first flattening. No chains, no cycles.
- **A line override outranks a merge**, so unmerging never disturbs a line the owner placed by hand.
- **Names are unique within a recording**, compared case-insensitively after trimming. Naming a speaker with a name already in use is refused with a message that offers the merge instead. Length 1 to 80 characters.
- **`manual:<n>` speakers** exist so a line can be given to someone diarization never produced. `n` is the next unused integer.
- **Limits:** at most 1,000 entries in `lines` (keeps the row well under the item size limit). Past that the edit is refused with a plain message.
- **An empty edit set removes the attribute** and points `transcriptS3Key` back at `baseTranscriptKey`.

**Segment ids.** The derived transcript adds `id` to each segment: `s<index>`, the segment's position in the base object. The base is immutable, so the id is stable across every edit. `TranscriptSegment.id` is optional; older objects simply lack it. The timeline uses `id` for its event id when present and falls back to today's `voice:<userId>:<startedAt>` otherwise, which also removes the duplicate-id case after a merge.

**Timeline events** today carry only a display string for the speaker. They gain `segmentId`, `speakerKey` and `editable`, which the client needs to call the mutation and to decide whether to show a menu.

**Derived segments** carry the surviving speaker's key in `userId` and its name in `username` and `displayName`. Keys keep their `system:` or `manual:` prefix, so nothing downstream can mistake one for a Discord id.

### Write path

One tRPC mutation, `meetings.editSpeakers`, taking `expectedRevision` (0 when no edits exist) and exactly one operation:

- `rename { speaker, name }` (an empty name restores the machine label)
- `merge { from, into }`
- `unmerge { speaker }`
- `reassignLine { segmentId, speaker }` or `reassignLine { segmentId, newName }`
- `restoreLine { segmentId }`
- `reset {}`

Steps:

1. Authorize (see Permissions). Refuse a meeting whose speakers are all locked.
2. Load the row; refuse if `revision` differs from `expectedRevision` (the client refetches and retries).
3. Apply the operation to the edit structure and validate the rules above.
4. Load the base object, derive the transcript, and write it beside the base under a key unique to this write: `transcript-speakers-<revision>-<uuid>.json`. A unique key means an object orphaned by a failed row update can never block a later edit.
5. Conditionally update the row: new `speakerEdits`, new `transcriptS3Key`, condition on the old revision. If the condition fails, report the conflict; the object just written is an orphan.
6. Superseded and orphaned derived objects are not deleted in v1 (decision 5). The service has no `s3:DeleteObject` on the transcripts bucket, and the bucket is versioned with no noncurrent-version expiry, so a delete would not remove the content anyway.

The derive step is a pure function of base and edits, in its own module with no I/O. It must reuse `formatTranscriptLine` so that deriving with an empty edit set reproduces the base `text` byte for byte; that equality is a required test. The derive step applies the same filter as today's writer, which leaves segments with empty text out of `text`. `formatTranscriptLine` uses `toLocaleString`, so the builder should confirm the runtime locale and timezone are fixed in production and pin them if the test shows any drift.

The row update is a dedicated conditional write, not a new part in `updateDelivery`. The transcript is not a Discord-delivered part, and for personal recordings nothing is delivered at all.

Knock-on effects of the key swap, all existing behavior: search re-projects through the stream; open Ask and search locators return `source_changed`; an MCP client paging the transcript mid-edit sees shifted offsets (the MCP path has no revision guard today; noted as a follow-up, not fixed here). If a row has chapters, the write re-points `chapters.transcriptKey` to the new key, because segment timing is unchanged; personal recordings have none today.

### Notes

Renaming does not reach names already written into the notes, and a re-attribution can make a sentence in the notes wrong in a way no find-and-replace can fix. The existing correction flow already handles "the notes are wrong, here is why, show me a diff".

- After any speaker edit, if the current notes were last written before the edit, the transcript shows a banner: "Notes still use the earlier speaker labels" with an **Update notes** action.
- The action calls the existing `suggestNotesCorrection` with a suggestion the server composes from the edit structure (which label is now which name, which speakers were merged, which lines moved) and the derived transcript. The owner sees the existing diff and approves or rejects.
- Approval goes through the existing `applyNotesCorrection` and `updateMeeting` with a new `NotesEditSource` value, `speaker_edit`. That gives the version check, `notesHistory`, `suggestionsHistory`, summary regeneration and Notion sync with no new machinery.
- The composed suggestion is built on the server, not sent by the client. It lists every rename and merge, and the first 20 moved lines with their timestamps; beyond that it gives a count and tells the model to follow the corrected transcript, which it receives in full. It stays within the existing 1,500-character suggestion limit.
- A `speaker_edit` correction skips dictionary teaching. A person's name is not a dictionary term.
- It is owner-triggered, not automatic, so five renames in a row cost one LLM call, and hand-edited notes are never rewritten without the owner seeing the diff.

**Notes already posted to Discord.** In v1 the question does not arise: the only editable speakers are in personal recordings, whose notes are portal-only (`unpublished` policy). The answer for any later guild scope is already determined by this design: the notes change is a `correction` mutation through `updateMeeting`, so `requestMeetingUpdateDelivery` raises the desired revision and the update worker edits the posted messages in place, the same path the retry publication work in PRs 648 and 649 hands off to. No new delivery path, and no regeneration.

Not updated, and accepted: saved Ask answers keep the names they were written with.

### Permissions, personal data and logging

- **Who may edit:** whoever may edit the meeting's notes today, through `ensurePortalUserCanEditMeetingNotes`. For a personal recording that is the owner and nobody else. People the recording is shared with see the names and cannot change them. Reusing the notes rule means a later guild scope inherits "owner, or Manage Channel on auto-recorded meetings" without a new policy.
- **Scope of a name:** one recording. Naming "Dana" here does nothing to any other recording (decision 2).
- **Who sees names:** everyone who can read the transcript, including viewers of a share link. The owner chooses to type a name knowing the recording's sharing state; the docs page says so.
- **What is logged:** the row keeps `updatedBy`, `updatedAt` and `revision`. The application log records the operation type, the meeting, the editor and the resulting revision. Names are never logged. Analytics events, if added, carry the operation type only, per `docs/engineering/product-analytics.md`.
- **What is retained:** the base object, every derived object ever written, and the edit structure. Removing a name removes it from the current transcript and from `speakerEdits`, so no reader shows it. It does not erase it from storage: superseded derived objects remain in S3 (decision 5), and if notes were updated, `notesHistory` and `suggestionsHistory` keep the earlier text as they do for any correction. The docs page must not promise erasure. This matches today's posture, where a recording has no user-facing delete at all.

### The biometric boundary

Typing a name next to a line is not biometric processing. Three things would cross the line, and none is in this design:

1. Computing or storing a voice embedding for a speaker.
2. Matching a speaker in one recording to a speaker in another by sound.
3. Linking a speaker to a durable person record that a voiceprint could attach to.

Where voiceprints would plug in later, without changing this model:

- A `personId` on a `speakers` entry, pointing at a future per-user person record. That link is the consent gate, since it is what makes enrollment possible.
- The corrected speaker-to-lines mapping (`speakers` plus `lines`) is the clean, human-verified labelling an enrollment step would use to pick audio.
- Discord meetings already have an account identity per speaker; a mesh across desktop, microphone and Discord audio would join on the person record, not on this structure.

### Screens

Specified in BASIC design system components (`@bitrate-labs/design-system`), with the Mantine equivalent the portal uses today. Nothing needed is missing from the design system. See decision 4 for which one the first build uses.

| Element                                     | Design system                 | Mantine today                                                   |
| ------------------------------------------- | ----------------------------- | --------------------------------------------------------------- |
| Speaker name as a menu trigger on each line | `dropdown-menu`               | `Menu`                                                          |
| Pick an existing speaker or type a new name | `combobox`                    | `Combobox` (not yet used in the portal)                         |
| Rename field                                | `input` inside `popover`      | `TextInput` in `Popover`                                        |
| Speakers list                               | `popover` with `item` rows    | `Popover`                                                       |
| Result with Undo                            | `sonner` toast with an action | `notifications.show` with a button (no Undo pattern exists yet) |
| "Edited" marker                             | `badge` with `tooltip`        | `Badge`, `Tooltip`                                              |
| Notes banner                                | `alert`                       | `Alert`                                                         |

**Timeline line, editable speaker, owner viewing:**

```text
(D) Dana  v                                   00:14:32
    We should ship the pricing page first.

      +--------------------------------+
      | Rename...                      |
      | Merge into                   > |
      | This line was someone else   > |
      +--------------------------------+
```

**Speakers list, opened from a "Speakers" button beside the existing timeline filter:**

```text
Speakers
  Me                       31 lines
  Dana                     42 lines   Rename  Merge into...
    includes Speaker 5                Split back
  Speaker 3                18 lines   Rename  Merge into...
  ------------------------------------------------------
  Reset all speakers to the original
```

Calls made here, not offered as choices:

- **No confirmation dialog for merge.** It is reversible, so it applies at once and the toast offers Undo; the Speakers list keeps "Split back" for later. Only "Reset all" asks first, since it discards many edits.
- **Edits apply immediately**, one mutation per action, optimistic in the UI. No separate edit mode.
- **Rename is inline in a popover**, not a modal.
- **A re-attributed line shows a small "edited" marker** to the owner, with the original speaker in the tooltip. Other viewers see only the result.
- **Locked speakers** (Me, Discord users) render as today, with no menu.
- **Viewers without edit rights** see no menus and no Speakers actions.
- Undo calls the inverse operation (`rename` back, `unmerge`, `restoreLine`).

### Tests and docs

- **Pure derive function:** unit tests for the resolution order, flat merges, override outranking merge, empty edits reproducing the base byte for byte, and stable ids.
- **Mutation:** permission refusal, revision conflict, limits, duplicate-name refusal, reset restoring the base key.
- **Timeline service:** event ids from `segment.id`, fallback for objects without it.
- **Storybook:** stories with play assertions for the line menu, the Speakers list (plain, merged, with a manual speaker), the notes banner, the read-only viewer, and a locked-speaker meeting. One representative screenshot of the timeline with the Speakers list open, desktop and mobile widths.
- **Docs:** a page in `apps/docs-site/` on naming, merging and fixing a line, what viewers of a shared recording see, and how to update notes afterwards. A line in `docs/engineering/invariants.md`: speaker names never enter `participants` or `attendees`, and the base transcript is never rewritten.
- No ADR is needed unless decision 1 or 2 goes to option B; either of those changes a data contract and gets one.

## Decisions for the owner

Each has a recommendation. Everything else in this document is settled unless the owner objects.

**1. Which meetings can be edited?**

- **A (recommended): only machine-labelled speakers,** which today means remote voices in desktop recordings. Discord meetings are unchanged; their attribution comes from the account that spoke.
- **B: also allow a display-name override on Discord speakers.** Costs: guild `text` is LLM-cleaned and cannot be re-rendered, so names must be substituted in place; notes mention people by Discord id and resolve at read time, so overrides need a second resolution path; guild permissions and already-posted notes come into play; and it lets one member change how another real, identified member is shown. Roughly doubles the work and carries the personal-data risk.

**2. Is a name per recording, or a reusable known person?**

- **A (recommended): per recording.** Free text, with suggestions from names already used in the same recording.
- **B: a per-user People list now,** with speakers pointing at a person. More convenient across recordings and it is the eventual home of voiceprints, but it creates a durable store of third-party names that needs its own delete and export handling, and its shape depends on consent decisions the voiceprint design has not made. About one extra PR, plus an ADR.

**3. What happens to notes after speaker edits?**

- **A (recommended): the owner clicks "Update notes" and approves a diff,** through the existing correction flow. One LLM call per click.
- **B: automatic correction after each edit.** No click, but an LLM call per edit and notes that change without review.
- **C: nothing.** Notes keep "Speaker 2" until edited by hand.

**4. Which UI library does the first build use?**

The portal has no design-system dependency installed yet, and the transcript timeline is entirely Mantine.

- **A (recommended): build in Mantine now,** using the mapping above, and move with the timeline when it migrates. No new styling system inside one timeline row.
- **B: make this the first design-system surface in the portal.** Requires landing the design-system foundation (package, tokens, Tailwind) in Chronote first, and the speaker menus would sit inside Mantine rows until the timeline moves.

**5. Are superseded transcripts with removed names deleted from storage?**

- **A (recommended for v1): no.** They stay in S3, unreachable from the product, like every other transcript object today. No infrastructure change. The docs say names can be changed or removed from view, not erased.
- **B: yes.** Needs a Terraform change the owner applies before the feature ships: `s3:DeleteObject` for the service on the derived-object keys, plus noncurrent-version expiry on the bucket, since versioning otherwise keeps the content. Better privacy story for third-party names; adds an infra PR and an Apply in front of the feature. Worth doing together with a general "delete my recording" feature, which does not exist yet.

**6. Undo.** Recommended and assumed: every action can be undone, merges can be split back at any time, and "Reset all" returns to the diarized original. No full version history of speaker edits is kept beyond that. Say so if a history is wanted.

## Left to the builder

- Whether the notes-correction entry point takes the composed suggestion as a new server-side route or a parameter on the existing one.
- Confirming `suggestNotesCorrection` and `applyNotesCorrection` behave for personal recordings as they do for guild meetings.
- Whether a personal upload can ever be reprocessed into a new attempt after its meeting row exists; if it can, edits whose `baseTranscriptKey` no longer matches are discarded with the old attempt.
- Whether anything persists timeline event ids (deep links, Ask citations) before changing how they are built.
- Exact wording of messages, and the Storybook fixture shape.
- Follow-up, out of scope: a revision guard on MCP transcript paging.
