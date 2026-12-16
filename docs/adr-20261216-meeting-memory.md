# ADR-20261216: Give server admins control over meeting memory

Status: Proposed for Sandbox
Date: 2026-12-16
Owners: Notes and server settings

## Context

Short references to recurring projects are hard to interpret. An admin can
explain the server once, but the work changes. The existing notes path can
include excerpts from prior meetings in a voice channel. Saving a growing
summary of those excerpts would make it difficult to respect a later edit or
change in access. Two meetings on one server can have different audiences.

## Decision

An admin can replace excerpts with short topics from new meetings or turn
off both kinds of history. The server context an admin writes stays separate.
An untouched server keeps its existing behavior.

```mermaid
flowchart TD
  A["First meeting guide or Server settings"] --> B["Open Meeting memory"]
  B --> C["Turn on meeting memory"]
  C --> D["Record and deliver notes"]
  D --> E["Check for a topic in the transcript and notes"]
  E --> F["Review recent topics in Server settings"]
  F --> G["Clear memory and start fresh"]
  B --> H["Turn off history"]
```

The server setting stores a generation and a start time. A conditional write
changes that generation on enable, disable and reset. A stale browser must
reload. An absent setting permits the existing excerpts. An unreadable one
omits history. The guide loads no history for these controls. A separate
review request checks access to each current source among the last 12 server
meetings. Managing the server alone does not grant a new reading permission.

Only an eligible summary request can select a topic. A final instruction
replaces the saved prompt's two-key format for this request. Models that
support structured output get a three-field schema. Older models keep JSON
mode. A null topic is valid. Neither path changes the saved prompt or adds
a model call. The model must omit sensitive details, people and instructions. Code checks a narrow phrase
format and requires a match in both the new notes and transcript. The
terminal save stores a range in the notes, the destination and revision
information. It does not copy text to settings. No source is backfilled.

For final notes, take the latest eligible topics from the same server, voice
channel and destination. Limit the query to the configured depth plus one
slot for the current recording, at most six records. Use up to five topics
of 96 characters each from the last 30 days. Read the current rows with
strong consistency and recheck the setting after the query. Omit the
optional input on failure. The original saved model and base prompts still
control recovery. Automatic topics are resolved at use time and stay out of
the frozen capture, transcription, images and Ask.

Private, personal, archived, demo and undelivered meetings cannot supply
topics. Access changes and content revisions retire existing references.
Deleted meetings have no row to supply one. The notes prompt treats prior
topics as untrusted background. Current evidence and explicit context win.

## Consequences

The topic list adapts without another model request. Resetting it changes
future use. Previously issued model requests, existing notes and saved
recordings remain unchanged. The phrase check establishes provenance. It
cannot guarantee a topic is useful or detect every sensitive term. Server
admins should keep meetings with different audiences in separate channels.

Roll out readers and writers together. A binary from before this decision
does not know the new off switch. Keep a compatible build available before
a production rollout and consider the older excerpt behavior when planning
a rollback. Sandbox validation uses controlled data.

## Alternatives Considered

- A shared server summary could copy a detail between unrelated rooms.
- A separate background job would add latency and retry ownership for an
  optional improvement.
- Reading channel messages would require a different source and permission
  model. This implementation uses the meetings people already record.
