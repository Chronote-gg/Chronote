# Speaker editing: name, merge and re-attribute speakers in a transcript

- **Status:** Approved by the owner 2026-12-09 (People list private per user)
- **Date:** 2026-12-08
- **Depends on:** PR 704 (desktop diarization, `desktop-diarization` branch), which produces the `Speaker N` segments this feature edits. Build after it merges.
- **Code facts verified against:** `master` at `d03bbf6b` and `origin/desktop-diarization`. Line numbers drift; function names are the anchor.

## Intent

Diarization labels the remote voices in a desktop recording as anonymous `Speaker 1..N`. The owner of the recording knows who those people are and can hear when the labels are wrong. This feature lets them fix it by hand:

1. **Name** a speaker ("Speaker 2" becomes "Dana").
2. **Merge** two speakers that are the same person ("everything Speaker 5 said was Dana").
3. **Re-attribute** one line to a different person.

It is the first step toward automatic labelling by voiceprint, and it deliberately stops short of it. Naming is typing text next to a line. It involves no audio analysis. The names come from a private People list the owner keeps, so a person named once can be picked again in the next recording. The data model leaves a marked place where a voiceprint system would attach later.

## Goals

- The owner can name, merge and re-attribute speakers in the portal transcript, and every reader of the transcript (timeline, export, share page, search, Ask, MCP) shows the result.
- Every edit is reversible, earlier states can be restored from a history, and the diarized original is never lost.
- Notes can be brought in line with the new names through the existing correction flow, with a diff the owner approves.
- One data model that describes speakers in both Discord meetings and desktop recordings.

## Non-goals

- Voiceprints, enrollment, automatic recognition, or any cross-recording identity.
- Splitting one line into two (a diarized turn that contains two voices). Re-attribution moves a whole line.
- Editing the words of the transcript.
- A shared or server-wide directory of people. The People list is private to the user who keeps it.
- Renaming a person everywhere at once, or finding every recording a person appears in.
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

In short: a speaker whose key starts with `system:` came from a machine guess and is editable. A speaker identified by an account is locked. The same structure describes both, so if the owner later wants display-name overrides on Discord meetings, it is a rule change and extra rendering work, not a second model.

## Constraints found in the code

- **Readers use pre-rendered text.** Every reader of the stored transcript except the timeline reads its `text` field: portal detail, export, share page, MCP `get_meeting_transcript`, search projection, Ask passages, both notes-correction paths. Any edit has to change `text` as well as `segments`.
- **Desktop `text` can be re-rendered; guild `text` cannot.** Desktop text is `formatTranscriptLine` over the segments. Guild text uses a different label format (`Nick (@handle)`), carries a notice header, and is LLM-cleaned when premium cleanup is on, while segments hold the raw text. This is the main reason Discord meetings stay out of v1.
- **Segments have no stable id.** The timeline builds `voice:<userId>:<startedAt>`, which changes when the speaker changes and can collide after a merge.
- **Replacing a transcript has one precedent.** Processing retry writes a new immutable object (`storeRetryTranscript`, `IfNoneMatch`) and swaps `transcriptS3Key`. The swap re-projects search by itself (the key is in `meetingSearchSourceRevision`), makes Ask and search locators fail cleanly with `source_changed`, invalidates chapters (`verifiedMeetingChapters` compares keys), and silently shifts MCP paging offsets.
- **Rewriting an object under the same key is invisible to search**, because projection is triggered by the DynamoDB stream. Every edit must change the row.
- **Notes are stored once, with names in the text.** They have versioning and audit already: `notesVersion`, `notesHistory[]`, `suggestionsHistory[]`, and `updateMeeting` with a `notesEdit` check.
- **Personal recordings publish nothing to Discord.** Their update policy is `unpublished`, they have no chapters, and their `participants` hold only a synthetic "Me".
- **DynamoDB compatibility comes first.** Everything here is additive: two optional attributes on the meeting row, one optional field on a segment, and one new table for People.

## Approaches

**A. Overlay at read time.** Store the edits on the meeting row and leave the transcript object alone; every reader applies the edits as it reads. Undo is trivial and the original is untouched. Rejected: about ten readers consume `text` in different services, the search projection and MCP paging would each need the overlay, and one missed reader shows stale names forever.

**B. Rewrite on every edit.** Each edit loads the current transcript, changes it, writes a new object and swaps the key, as the retry path does. Readers need no change. Rejected as the primary design: the current state becomes the product of a chain of rewrites, undo needs a history of keys, a merge cannot be told apart from many re-attributions afterwards, and there is no clean record of which machine speaker became which person, which is the record a voiceprint system needs.

**C. Edits as data, transcript as a derived object (recommended).** The diarized transcript object is the immutable base. The edits live on the meeting row as a small structure. On each edit the server re-derives the full transcript from base plus edits, writes it to a new key and swaps `transcriptS3Key`. Readers need no change, as in B. Undo and reset are edits to the small structure, as in A. The mapping from machine speaker to named person is explicit and durable.

The cost of C over B is one pure function (base plus edits gives transcript) and the rule that the base is never rewritten. It is the recommendation.

## Design

### Data model

One optional attribute on the `MeetingHistory` row holds the current edits (a second, `speakerEditHistory`, is described under History):

```ts
speakerEdits?: {
  revision: number;            // +1 per accepted edit, used for the conditional write
  baseTranscriptKey: string;   // the diarized original; never rewritten or deleted
  speakers: Record<string, {   // key: a diarized key, or "manual:<n>" for a person the owner added
    personId?: string;         // the person in the owner's People list
    name?: string;             // that person's name when chosen; absent means the machine label ("Speaker 2")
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
- **A named speaker always points at a person.** Typing a new name creates the person; picking an existing one reuses it. `name` is a copy taken at that moment, so the transcript never depends on a lookup.
- **A person appears once per recording.** Choosing a person who is already a speaker here is refused with a message that offers the merge instead.
- **`manual:<n>` speakers** exist so a line can be given to someone diarization never produced. `n` is the next unused integer.
- **Limits:** at most 1,000 entries in `lines` (keeps the row well under the item size limit). Past that the edit is refused with a plain message.
- **An empty edit set** (after a reset, or after undoing everything) points `transcriptS3Key` back at `baseTranscriptKey` but keeps the attribute with empty `speakers` and `lines`, so `revision` never restarts and history entries stay unambiguous.

**Segment ids.** The derived transcript adds `id` to each segment: `s<index>`, the segment's position in the base object. The base is immutable, so the id is stable across every edit. `TranscriptSegment.id` is optional; older objects simply lack it. The timeline uses `id` for its event id when present and falls back to today's `voice:<userId>:<startedAt>` otherwise, which also removes the duplicate-id case after a merge.

**Timeline events** today carry only a display string for the speaker. They gain `segmentId`, `speakerKey` and `editable`, which the client needs to call the mutation and to decide whether to show a menu.

**Derived segments** carry the surviving speaker's key in `userId` and its name in `username` and `displayName`. Keys keep their `system:` or `manual:` prefix, so nothing downstream can mistake one for a Discord id.

### Write path

One tRPC mutation, `meetings.editSpeakers`, taking `expectedRevision` (0 only when the row has never been edited) and exactly one operation:

- `rename { speaker, personId }` or `rename { speaker, newName }` (creates the person), or `rename { speaker }` alone to restore the machine label
- `merge { from, into }`
- `unmerge { speaker }`
- `reassignLine { segmentId, speaker }`, or with `personId` or `newName` for someone who is not yet a speaker here
- `restoreLine { segmentId }`
- `reset {}`
- `restore { revision }` (see History)

Steps:

1. Authorize (see Permissions). Refuse a meeting whose speakers are all locked.
2. Load the row; refuse if `revision` differs from `expectedRevision` (the client refetches and retries).
3. Apply the operation to the edit structure and validate the rules above.
4. Load the base object, derive the transcript, and write it beside the base under a key unique to this write: `transcript-speakers-<revision>-<uuid>.json`. A unique key means an object orphaned by a failed row update can never block a later edit.
5. Conditionally update the row: new `speakerEdits`, new `transcriptS3Key`, condition on the old revision. If the condition fails, report the conflict; the object just written is an orphan.
6. Superseded and orphaned derived objects are not deleted in v1 (decision 5), which is also what makes history restore possible. The service has no `s3:DeleteObject` on the transcripts bucket, and the bucket is versioned with no noncurrent-version expiry, so a delete would not remove the content anyway.

The derive step is a pure function of base and edits, in its own module with no I/O. It must reuse `formatTranscriptLine` so that deriving with an empty edit set reproduces the base `text` byte for byte; that equality is a required test. The derive step applies the same filter as today's writer, which leaves segments with empty text out of `text`. `formatTranscriptLine` uses `toLocaleString`, so the builder should confirm the runtime locale and timezone are fixed in production and pin them if the test shows any drift.

The row update is a dedicated conditional write, not a new part in `updateDelivery`. The transcript is not a Discord-delivered part, and for personal recordings nothing is delivered at all.

Knock-on effects of the key swap, all existing behavior: search re-projects through the stream; open Ask and search locators return `source_changed`; an MCP client paging the transcript mid-edit sees shifted offsets (the MCP path has no revision guard today; noted as a follow-up, not fixed here). If a row has chapters, the write re-points `chapters.transcriptKey` to the new key, because segment timing is unchanged; personal recordings have none today.

### People

A person is a name the user has given someone, kept so it can be reused.

- **Private to its owner.** One new DynamoDB table, partition key `ownerUserId`, sort key `personId` (a UUID), with `name`, `createdAt`, `updatedAt`. Only the owner can read or change their list. Nobody else, including people a recording is shared with, sees the list; they see only the names written into transcripts they can already read.
- **Why private and not shared.** The owner asked whether this should be a shared identity system. A shared directory would make one user's label for a third party visible to others, let whoever names someone first define them for everyone, and store names of people who never agreed to be listed. The shared identity that already exists is the person's own Discord account, and the right way to join the two later is a link from a private person record to an account, made with that account holder's consent. That link is the voiceprint consent gate and is not built here. Private lists now do not block it.
- **Names are unique within one owner's list**, compared case-insensitively after trimming, 1 to 80 characters.
- **Renaming a person** changes the list and future picks. Recordings already labelled keep the name they were given until the owner edits them; nothing fans out across recordings in v1.
- **Deleting a person** is a real delete of the record, from day one, with no tombstone. It removes the person from the list and from every future pick. It does not reach back into recordings. What remains, and the docs page says so plainly:
  - the name in `speakerEdits` and in the transcript of each recording where the owner used it, until the owner relabels that speaker there;
  - the name in superseded transcript objects and the copy of the edits each one carries (decision 5), which history can still reach;
  - the name in notes, `notesHistory` and `suggestionsHistory` if notes were updated, and in the LLM trace of that update;
  - the record itself in DynamoDB point-in-time recovery for its 35-day window.

  History entries on the row hold no name; the objects they point to do. Reaching back into recordings would need an index from person to recordings, which is deliberately not kept (see Non-goals).

- **Export.** A user's People data is the list itself: each person's `name`, `createdAt` and `updatedAt`. It contains no audio, no voice features and no list of recordings. If user data export tooling exists or is added, the People table joins it in that form.
- **Isolation rules.** Every People read and write runs under the caller's own `ownerUserId` as the partition key, and no procedure accepts an owner id as input. When an edit names a `personId`, the server loads that person from the caller's list and copies `name` from it; a name sent by the client alongside a `personId` is ignored. Timeline events and the share payload carry `speakerKey` and the display name, never `personId` or the edit structure, and `editable` is false on the share path.
- **Management screen:** a "People" section in portal settings to rename and delete. People are created only from the transcript, at the moment of naming.
- **Infrastructure, in two PRs.** Merges deploy unattended and Terraform applies only from `master`, so a table and the code that reads it cannot share a PR: the code would deploy before any Apply.
  - **PR 1:** the table (following `dictionary_table`: on-demand billing, point-in-time recovery, the general KMS key), its ARN in the ECS task policy, the sandbox bootstrap table list, local table init, and the ADR (`docs/adr-YYYYMMDD-speaker-people.md`). After merge: Plan, then the owner's Apply. The Sandbox Terraform role is limited to an exact table list, so an administrator bootstrap Apply comes before a sandbox plan can create the table.
  - **PR 2:** the code, merged only after the Apply.

  This is the only infrastructure change in the design.

### History

- Every accepted edit appends to `speakerEditHistory` on the meeting row: `{ revision, operation, editedBy, editedAt, transcriptKey }`, where `operation` is the operation type only, never a name. The list keeps the latest 50 entries.
- Each derived transcript object carries a copy of the `speakerEdits` structure it was derived from. Since derived objects are never deleted, any listed revision can be restored. History only moves forward; restoring is itself an entry.
- **Restore rules.** `restore { revision }` accepts only a revision still in the list and loads the object named by that entry's `transcriptKey`. An entry that points at the base object means an empty edit set. The copy is applied through the normal write path (re-derive, new key, conditional update with `expectedRevision`), never by pointing back at the old key. A `personId` in the copy that is no longer in the caller's People list goes back to the machine label, so restore cannot bring back a deleted person's name. If the object is missing, or its `baseTranscriptKey` differs from the current one, the restore is refused and nothing changes.
- The history entry is appended in the same conditional update as the edit.
- The Speakers list shows the history with who and when and a Restore action per entry. "Reset all" remains the shortcut to the diarized original.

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

- **Who may edit:** in v1, the recording's owner and nobody else, checked through `ensurePortalUserCanEditMeetingNotes` plus an explicit owner check. The owner requirement matters because `personId`s come from the editor's private list; before any wider scope (a guild meeting, or the existing `editor` share role), the row must record whose list each `personId` came from. People the recording is shared with see the names and cannot change them.
- **Scope of a name:** the person lives in the namer's private People list and can be reused across their recordings. Naming someone in one recording changes no other recording.
- **Who sees names:** everyone who can read the transcript, including viewers of a share link. The owner chooses to type a name knowing the recording's sharing state; the docs page says so.
- **What is logged:** the row keeps `updatedBy`, `updatedAt`, `revision` and the edit history described above. The application log records the operation type, the meeting, the editor and the resulting revision. Names are never written to application logs. One exception to state openly: "Update notes" sends the composed suggestion, with names, to the LLM, and that call is traced like every other notes correction. Analytics events, if added, carry the operation type only, per `docs/engineering/product-analytics.md`.
- **What is retained:** the base object, every derived object ever written, and the edit structure. Relabelling a speaker removes the name from the current transcript and from `speakerEdits`, so no reader shows it (search follows when it re-projects). Deleting a person from the People list does not do this; see People. It does not erase it from storage: superseded derived objects remain in S3 (decision 5), and if notes were updated, `notesHistory` and `suggestionsHistory` keep the earlier text as they do for any correction. The docs page must not promise erasure. This matches today's posture, where a recording has no user-facing delete at all.

### The biometric boundary

Typing a name next to a line is not biometric processing, and neither is a list of names. The People list is contact data: text the owner typed. Two things would cross the line, and neither is in this design:

1. Computing or storing a voice embedding for a speaker or a person.
2. Matching a speaker in one recording to a speaker in another by sound.

The People list does bring the product one step closer, because a durable person record is what a voiceprint would attach to. That is why the list is private, holds a name and nothing else, and can be deleted.

Where voiceprints would plug in later, without changing this model:

- A voiceprint attaches to a person record. Enrollment, and the consent it needs from the person whose voice it is, is the gate.
- The corrected speaker-to-lines mapping (`speakers` plus `lines`, each speaker with a `personId`) is the human-verified labelling an enrollment step would use to pick audio.
- Discord meetings already have an account identity per speaker. A mesh across desktop, microphone and Discord audio would join a person record to a Discord account by an explicit, consented link.

### Screens

The first build uses Mantine, which the whole timeline uses today, and moves to the BASIC design system (`@bitrate-labs/design-system`) with the timeline. The table gives both so the migration is a mapping, not a redesign. Nothing needed is missing from the design system.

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
  History
    Merged two speakers        you, 2 min ago     Restore
    Named a speaker            you, 5 min ago     Restore
  Reset all speakers to the original
```

Calls made here, not offered as choices:

- **No confirmation dialog for merge.** It is reversible, so it applies at once and the toast offers Undo; the Speakers list keeps "Split back" for later. Only "Reset all" asks first, since it discards many edits.
- **Edits apply immediately**, one mutation per action, optimistic in the UI. No separate edit mode.
- **Rename is inline in a popover**, not a modal: a combobox of the owner's People, with "Create" for a name not in the list.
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
- **People:** list isolation between owners, uniqueness, delete leaving names in place. **History:** cap at 50, restore producing a new revision.
- The docs page also covers the People list: that it is private, how to rename and delete, and that deleting a person does not change past transcripts.

## Decisions made by the owner (2026-12-09)

1. **Which meetings:** only machine-labelled speakers, which today means desktop recordings. Discord meetings are unchanged.
2. **Name scope:** a reusable People list now. The owner was unsure whether it should be per-user or a shared identity system and asked for a recommendation; this document recommends private per-user lists, for the reasons under People. The owner approved this on 2026-12-09.
3. **Notes:** the owner clicks "Update notes" and approves a diff.
4. **UI library:** Mantine for the first build.
5. **Superseded transcripts:** not deleted. The docs say names can be changed or removed from view, not erased.
6. **Undo:** every action undoable, plus an edit history with restore.
7. **Deleting a person** does not scrub their name from past recordings; the owner accepted this limit on 2026-12-09 after the review of the People section.

## Left to the builder

- Whether the notes-correction entry point takes the composed suggestion as a new server-side route or a parameter on the existing one.
- Confirming `suggestNotesCorrection` and `applyNotesCorrection` behave for personal recordings as they do for guild meetings.
- Whether a personal upload can ever be reprocessed into a new attempt after its meeting row exists; if it can, edits whose `baseTranscriptKey` no longer matches are discarded with the old attempt.
- Whether anything persists timeline event ids (deep links, Ask citations) before changing how they are built.
- Exact wording of messages, and the Storybook fixture shape.
- Whether user data export or deletion tooling exists that the People table should join.
- How name uniqueness is enforced given a UUID sort key (a name-lock item in a transaction, or an accepted race).
- Whether `notesHistory` is capped, since 50 history entries and up to 1,000 line overrides share the 400 KB row with it.
- Follow-up, out of scope: a revision guard on MCP transcript paging.
