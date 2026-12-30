# ADR-20261228: Web Ask starts in All meetings

Status: Accepted

Date: 2026-12-28

Owners: Portal and Ask

## Context

People often remember a decision without remembering which server hosted the meeting. The portal can already browse several sources together. Its question box previously limited the search to the server selected for administration.

## Decision

Home and Ask default to a private account conversation. The server builds the search scope from the caller's current meeting permissions, personal recording grants and each server's Ask policy. One agent can search those sources together. A server filter opens a fresh chat with that server's history and sharing rules. Discord `/ask` stays in its server.

My chats and Archived combine the user's own conversations from the account and eligible servers, ordered by last activity. Opening a chat keeps the combined list visible. The conversation retains its original search scope and sharing settings.

```mermaid
flowchart LR
  Home[Home] -->|Chat history| All[All meetings]
  Home -->|Send| Quick[Quick chat]
  Quick -->|Open full conversation| ReplyInScope[Same thread in Ask]
  Ask[Ask] --> All
  All -->|Open a server chat| Reply[Reply in its server]
  Reply -->|New chat| All
  All -->|Filter by server| Server[One server]
  Server -->|All meetings| All
  Link[Direct server link] --> Server
```

## Consequences

Account conversations use the reserved scope `all` inside each user's existing conversation partition. They cannot be shared. Their evidence identifies both the source and the meeting. Delivery and later reads recheck all evidence, including uncited meetings. Existing server chats and links keep their original scope and storage keys.

Portal discovery intersects the signed-in user's Discord servers with the bot's servers before checking current membership and policy. Account-wide Ask checks that list before starting a background run so a rejected Discord grant can trigger sign-in in the browser. Tools share the lookup without retaining or updating the HTTP session. The candidate list grants no access and never enters the persisted conversation.

Concurrent callers share one lookup. A failed lookup returns an error without scanning the bot's other servers. A later tool in the same run can try again. Only a 401 or 403 from the user's server lookup triggers sign-in recovery. Bot failures and rate limits leave the session intact.

History reads use bounded batches of the caller's partitions and recheck saved sources before returning titles or summaries. Each row carries its server ID because conversation IDs can repeat across partitions. Chats shared by others stay under Shared in the relevant server.

## Alternatives Considered

Remembering the last server silently excludes other sources. Running one chat per server duplicates work and leaves the user to compare separate answers.

## Notes

Switching scope carries only the draft text. The recent meetings date range on Home does not limit Ask. The notes-only fallback still uses a bounded recent history plus explicitly selected meetings.
