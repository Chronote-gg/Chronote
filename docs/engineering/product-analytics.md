# Product analytics reference

## Product analytics (PostHog)

- Server-side capture goes through `captureEvent` in `src/services/analyticsService.ts`. It no-ops without `POSTHOG_KEY`, never throws into a caller, and flushes on SIGTERM. Instrument at the **shared service** both the Discord command and the tRPC router already call, so one call site covers both surfaces.
- **Event properties carry shape, never content.** Counts, lengths, and enums are fine. Notes, transcripts, context prompts, dictionary terms, and question text are user data and must not leave the system as properties.
- **Exactly two identifiers are sent, and adding a third is a decision, not a detail.** The guild (server-level analysis is the point) and the acting Discord user as `distinct_id` (so portal and bot activity resolve to one person). Anything finer grained, a channel or message id for instance, is a stable identifier wearing a property's clothes: it needs a question that actually requires it _and_ a matching line in the privacy policy. A raw `channel_id` shipped on `meeting_started` and was caught in review.
- **A simple event is not a privacy-policy change (BASIC, 2026-10-28).** An event that carries only the two identifiers above and content-free shape (counts, durations, fixed enums, booleans) needs no policy edit, no What's New entry and no "Last updated" bump. Do not hold back or drop such an event over policy cost.
- **Outage recovery is `guildAvailable`, not `guildCreate`.** `GUILD_CREATE.js` emits `guildCreate` only for a guild that is **not already cached**, and only once `ws.status === Ready`; a cached guild returning from an outage takes the other branch and emits `guildAvailable`. Attach outage-recovery logic to `guildAvailable` or it will never run. `guildDelete` is symmetric: the gateway flags outages with `unavailable` and discord.js routes those to `guildUnavailable`, so a `guildDelete` really is a removal.
- The `joinedTimestamp` guard on `server_installed` covers a narrower case than an outage: a `GUILD_CREATE` re-emitted for a guild joined longer ago than the window, if it were ever dropped from cache while the client is Ready. A re-emission inside the window is still counted, so treat it as narrowing double counting rather than as idempotency.
- **The server count is not event-sourced.** `guild_count` is read from Discord and attached as a property, so it self-heals on every event. A cumulative sum of installs minus removals bakes in every dropped event permanently; do not replace the gauge with one.
- **Prometheus counters in `src/metrics.ts` are a separate concern and must not be merged with this.** They are dimensionless and cannot answer "which server" or "which person". Their call sites are still a useful map of moments worth an event.
- Verifying analytics is full of false negatives. Query the `events` table with the PostHog MCP's `execute-sql`; **`read-data-schema` lists event definitions, which lag ingestion**, so a newly shipped event is missing from it while its rows already exist.

## Welcome and recording attempts

Use `guild_id` for both signals. The installer, the person who starts the
meeting and the person who ends it can differ. Keep the existing
`server_installed`, `meeting_started` and delivered-notes milestones.

### Did Discord accept the welcome?

`server_welcome_dm_result` records one result from the worker that claimed
the guild-create receipt. Restrict install cohorts to `fresh_join = true`.
The flag uses the same join time check as `server_installed`, evaluated
before the installer lookup.

| Outcome                 | Meaning                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `accepted`              | Discord returned success for a DM to the `installer` or `owner`. Reading the message and clicking a link are unobserved. |
| `cannot_dm`             | Discord returned code 50007. The specific cause is unknown.                                                              |
| `send_failed`           | Another send error occurred. Delivery can be uncertain after a timeout.                                                  |
| `recipient_unavailable` | Recipient lookup failed or returned no usable user.                                                                      |
| `disabled`              | The welcome feature was off.                                                                                             |

`recipient` identifies the route. It is `none` if there was no target.
The owner is a fallback during lookup only. Sending a second message
after an error could duplicate the first one.

### Did someone try to record?

`meeting_start_result` measures handled start requests. Its `entry`
sets the counting boundary.

| Entry                           | First observable point                                                                                               |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `slash_command`, `context_menu` | The worker handles a Discord command. Context-menu validation can block it before the shared handler.                |
| `auto_record`, `mcp`            | One worker has won the recording reservation. Competing workers, untriggered rules and earlier denials are excluded. |

The event is emitted at resolution. An interaction that never reaches
a handler or a worker that stops mid-attempt can leave no event.

| Outcome       | How to interpret the reason                                                                                                                              |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `started`     | Initialization succeeded. Controls, the private acknowledgement and notes delivery happen later.                                                         |
| `blocked`     | A manual command hit a known prerequisite such as voice membership, an active meeting, the weekly limit, bot permissions or a notes destination problem. |
| `failed`      | The interaction failed, preparation failed before capture, or Discord voice never became ready.                                                          |
| `cancelled`   | A stop was requested or the channel emptied before capture.                                                                                              |
| `unconfirmed` | An error can overlap active capture. Check the existing start signal before drawing a conclusion.                                                        |

Manual commands use the acting Discord user as the distinct ID.
Automatic and remote reservations use the guild identity. No event includes
a target user, channel, meeting, message, role, answer, error text or URL.
The fixed `reason` values live in `src/services/meetingStartAnalytics.ts`.

For the first-week view, count servers once. Look at reasons among servers
with no observed start, then separately count those that recovered. Do not
classify a missing result as a failed DM or a server that never tried. Exclude
installs before the release when comparing coverage.

### Did someone use setup?

`welcome_portal_opened` records a signed-in visit with the welcome marker after
the server is verified. Someone else can follow a forwarded link. A missing
visit cannot establish whether the installer read the welcome.

`onboarding_opened` records a rendered guide. `onboarding_setup_action` adds
a fixed action (open Discord, portal or settings, edit, save or an error)
and a setting when relevant (`language`, `context` or `memory`). Entry is
`welcome`, `library` or `join`. Only include a server when membership is known.
Use `setting_changed` for actual server changes. No selected language, topic,
prompt, permission list or revision belongs in these events.

`portal_performance` reports whole-document FCP, LCP and INP in rounded
milliseconds. Group by the initial entry (`home`, `join`, `meetings`, `ask`).
A long-lived tab may cross several pages. Compare percentiles and event counts
together, as some visits have no interaction. Omit paths, URLs, DOM elements
and metric identifiers. Browser analytics respect Do Not Track.
