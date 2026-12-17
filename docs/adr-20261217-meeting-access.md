# ADR-20261217: Saved server meeting access

Status: Proposed

Date: 2026-12-17
Owners: Meeting library and server settings

## Context

A member can join a server after a meeting. If current channel access is enough to read the recording, opening a voice channel to new members can expose earlier business discussions. Servers also need a way to share a specific recording with people who missed it.

## Decision

Require current server membership and verify permissions on the server. Apply the [meeting access rules](meeting-access.md) to past and future saved meetings. Allow owners and Discord Administrators to read every server meeting. Default to all-member portal browsing and recorded attendees as ordinary readers. Channel permissions grant access only when enabled.

Store the portal and default reader policy in one versioned server override. Store voice channel reader roles in versioned channel overrides. A saved meeting can add or limit readers by user or role ID. Only selections on that meeting grant access outside the portal audience, via the authenticated direct path. Keep personal ownership and server artifact switches separate.

Require readers of versioned links and shared answers to qualify for their sources. Retire anonymous links to server meetings. Authorize each server audio request and recheck long-lived access. Retain automatic context for summaries, retries and live voice replies. Exclude sources limited to selected readers. Record permission decisions and delivery steps separately in private logs.

## Consequences

New members can browse without seeing other people's meetings by default. New role holders can inherit earlier history when configured. Existing selected-only lists now include the owner and Administrators. Former members lose access, including through old links. Restricted integrations require an enabled channel rule. Discord posting still has its own audience.

A later audience can learn details from a meeting it cannot open. Context selection does not check each future listener or reader against the original attendee list. Explain that risk alongside the reader controls. Limiting readers before reuse excludes the source from future automatic context. Existing copies remain.

Keep existing meeting records in place. Honor previous attendee opt-outs and empty selections. Interpret a legacy public sharing policy as server sharing without rewriting the stored value. Ignore previous manager decisions when authorizing a new operation. Recheck live MCP results at delivery and require the original scopes when polling. A missing policy uses defaults. If verification fails, withhold the affected data. New membership checks add Discord reads and make provider outages visible.

## Alternatives Considered

- Applying the new default only to new recordings leaves older meetings exposed to new members.
- Keeping role membership snapshots would prevent a role removal from taking effect without rewriting history.
- Counting every potential reader would require enumerating the server and still become stale. Preview one member against the saved rules and the proposed change.

## Notes

Deploy compatible authorization readers before allowing policy writes on a mixed fleet. Verify old links, legacy records and integration access on the candidate build. An older binary can reopen history or misread role selections. Roll forward with the protective checks intact. Previously issued storage URLs can last until their original expiry. Portal settings cannot recall previously delivered copies.
