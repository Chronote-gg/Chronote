# ADR-20261216: Installer welcome and first recording outcomes

Status: Proposed
Date: 2026-12-16
Owners: Discord onboarding and analytics

## Context

An install without a recorded start could mean the welcome never reached the
installer, someone could not start a recording, or the server has a meeting
planned for later. Counting starts alone cannot distinguish these cases.

## Decision

Keep the personalized greeting and put the three recording steps in a Discord
embed. Link directly to the same server in Discord and its meeting library in
Chronote. The live transcript link is an optional tip. Preserve the installer
lookup, owner fallback and single send.

Emit one welcome result per claimed installation and record start outcomes
at the Discord command or, for automatic and remote starts, after a worker
wins the recording reservation. Use fixed outcomes and reasons. Keep the
existing start and delivery events as the product milestones.

Use the same setup actions in the guide and an unfiltered, empty server
library. Let admins set the spoken language and add context directly. Load
settings only when opened. Keep a link to the full recording controls.
See [meeting memory](adr-20261216-meeting-memory.md) for the separate history control.

## Consequences

Operators can distinguish Discord acceptance, known obstacles and uncertain
outcomes. The bot cannot observe whether a person read the DM. Channel and
message identifiers stay out of analytics. A worker crash can leave a gap.

## Alternatives Considered

- A single link to Discord removes the shortcut to the server library.
- Mandatory setup adds a step to a recording that already works in Discord.
- Inferring failure from missing starts conflates waiting with blocked attempts.

## Notes

See the [event definitions](engineering/product-analytics.md#welcome-and-recording-attempts).
The welcome itself sends no reminders, reads no channel content and changes no settings.
