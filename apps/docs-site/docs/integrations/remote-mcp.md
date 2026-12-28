---
title: Connect Chronote to an AI assistant
sidebar_label: Remote MCP
slug: /integrations/remote-mcp
---

Use MCP, short for Model Context Protocol, to find meetings and read Chronote notes without leaving your AI assistant. Start with read access. Reading transcripts and controlling recordings require additional permissions.

In the Chronote web portal, you can return to this guide through **Workspace → Connect an AI assistant**.

## Connect with OpenCode

Chronote's remote Streamable HTTP endpoint is `https://api.chronote.gg/mcp`. Sign in with Discord through OAuth. You don't need to copy a token or API key.

Check `opencode --version` first. This example uses OpenCode **1.19.6**. OpenCode 2 uses [a different configuration format](https://opencode.ai/docs/mcp-servers/) with server names under `mcp.servers`. Don't use the JSON below for version 2.

1. In your project folder, create `opencode.json` with the configuration below. If the file already exists, merge the `chronote` entry into its `mcp` section and keep your other settings.

   ```json
   {
     "mcp": {
       "chronote": {
         "type": "remote",
         "url": "https://api.chronote.gg/mcp",
         "oauth": {}
       }
     }
   }
   ```

2. Run `opencode mcp auth chronote` to open the authorization page in your browser. If OpenCode already opened it, continue there.
3. Sign in with the Discord account you use for Chronote. On **Authorize Chronote MCP**, check the client name and requested scopes. For this quickstart, choose **Authorize** only if the request is for `meetings:read` alone. Choose **Deny** if it asks for more.
4. In the same folder, run `opencode mcp list` to check that `chronote` is connected.

Other clients need remote Streamable HTTP and browser-based OAuth. We haven't verified OpenCode 2 or other clients with Chronote. For an agent that cannot sign in through a browser, see [Service accounts](./service-accounts.md).

Self-hosted deployments use their own public API origin plus `/mcp` and need Discord OAuth and `OAUTH_SECRET` configured. Set `MCP_PUBLIC_BASE_URL` if the externally reachable API origin differs from the internal one.

## Try a read-only request

Ask your assistant:

> List up to three Chronote meetings I attended in the past seven days. Don't fetch transcripts or change anything.

The assistant should use `list_my_meetings` with `mode: "attended"`, `range: "past_7_days"`, and `limit: 3`. An empty list is fine if you haven't attended any accessible meetings in that period. This request needs only `meetings:read`.

## Permissions and privacy

Chronote checks your current meeting access before returning content. Authorizing a client does not give you access to more meetings. Transcript access also depends on the server's settings. See [Access rules](#access-rules) for details, including the stricter rules for restricted tokens.

The connected client receives the results of the tools it calls, which may include private meeting notes or transcripts. Check the client's privacy and retention policies before connecting, and grant only the scopes you need. Don't paste credentials into a prompt.

To remove the saved sign-in from OpenCode, run `opencode mcp logout chronote`. This does not erase results the client already received.

## Troubleshoot a connection

| Symptom                                                                                   | What to check                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The client gets a 404 or an HTML page instead of connecting                               | Use `https://api.chronote.gg/mcp`, not the portal or docs URL. Choose remote Streamable HTTP, not a local command.                                                                                                                                    |
| OpenCode reports `No MCP servers configured`                                              | Run `opencode --version` and check that you're in the folder with `opencode.json`. The configuration above places `chronote` under `mcp` for version 1, not `mcp.servers` as in version 2.                                                            |
| No browser opens, or the sign-in does not return to OpenCode                              | Retry `opencode mcp auth chronote` from the same machine and follow the browser prompt. Make sure you open it in a browser that can reach the client's callback.                                                                                      |
| The client keeps getting `401 unauthorized`                                               | A 401 before sign-in starts OAuth. If it persists after sign-in, check that `opencode mcp list` shows `chronote` as connected and reauthorize if needed.                                                                                              |
| A tool fails with `403 insufficient_scope`                                                | The connection lacks a scope required by that tool. Reauthorize only if you intend to grant it. See [OAuth scopes](#oauth-scopes).                                                                                                                    |
| A meeting is missing, or the tool says `Meeting access required.` or `Meeting not found.` | Check the Discord account, the date range and whether that account can open the meeting in Chronote. For follow-up calls, use the list item's `id`, not its `meetingId`. Reconnecting does not override meeting access or server transcript settings. |

## Available tools

- `list_servers`: Lists Discord servers where the authenticated user can access Chronote data.
- `search_meetings`: Searches accessible retained meeting titles, summaries and complete current notes. Results include the complete meeting notes and search-coverage status.
- `search_transcripts`: Searches passages only within a required, nonempty set of selected meetings. Requires both `meetings:read` and `transcripts:read`.
- `list_meetings`: Lists meetings in a server, with optional channel, date, tag, and archived filters.
- `list_my_meetings`: Lists meetings across servers for the authenticated user. It defaults to meetings the user attended in the past 7 days and can also list meetings the user can access. Use `all`, `today`, or `past_7_days` without `startDate` or `endDate`. Use `range: "custom"` when you need explicit date bounds. If the response includes `nextCursor`, pass it as `cursor` to fetch the next page.
- `get_meeting_summary`: Returns notes and metadata for one accessible meeting.
- `get_meeting_transcript`: Returns transcript text for one accessible meeting when that server allows transcript access. Use `offset` and `maxChars` to page through long transcripts.
- `start_meeting`: Starts a Chronote recording from the authenticated user's current Discord voice channel. Optionally pass `serverId`, `voiceChannelId`, `textChannelId`, `context`, and `tags`.
- `stop_meeting`: Stops the active Chronote meeting, either by `serverId` or by inferring the server from the authenticated user's current voice channel. Pass `meetingId` to guard against stopping the wrong meeting.
- `get_live_meeting_status`: Returns status for an active meeting.
- `get_live_meeting_transcript`: Returns currently available live transcript events when that server allows transcript access. Pass `serverId` so the request reaches the bot runtime that owns the meeting, and use `afterEventId` to page from the last event you saw.
- `get_meeting_control_request`: Checks a queued start, stop, or live meeting request by `requestId`.

For follow-up fetch tools, use the list item's `id` field. Do not pass the UUID-style `meetingId` field.

Example flow:

1. Call `list_meetings` or `list_my_meetings`.
2. Take the returned `id` value, for example `<server-id>#2026-05-08T01:06:47.307Z`.
3. Pass that `id` into `get_meeting_summary` or `get_meeting_transcript`.

For long transcripts, request a window at a time:

1. Call `get_meeting_transcript` with `id`, optionally adding `maxChars`.
2. If the response includes `truncated: true`, call it again with `offset` set to `nextOffset`.

## Search meeting history

When search is enabled, every plan can search the same accessible retained history. There is no last-5, last-25 or last-100 meeting entitlement. A partial or unavailable coverage status means results cannot establish that the library has been fully searched. Semantic readiness is reported separately from text coverage.

1. Call `search_meetings` with a nonempty `query`. Optional filters narrow servers, dates, voice or text channel, tags and archive state. Read the returned title and complete notes before investigating a transcript.
2. Pass the returned canonical references in `search_transcripts.meetingIds`, for example `[{ "serverId": "<server-id>", "id": "<canonical-meeting-id>" }]`, along with your transcript `query`. An empty meeting set is invalid. Transcript search never searches the whole library without a selected meeting set.
3. Follow `nextCursor` with the same query and filters to load another page. `pageSize` defaults to 10 and permits up to 25 records per page, independently of plan. Use the existing transcript read tool to inspect more of an accessible transcript.

Search applies current meeting access, transcript settings, OAuth scopes and service-account server/channel restrictions. A meeting reference identifies a record; it does not grant access.

## Live control tips

- Join the Discord voice channel before calling `start_meeting` without explicit IDs.
- If you are connected in multiple servers, pass `serverId`.
- If the server does not have a default notes channel, pass `textChannelId`.
- Write and live tools may return `requestStatus: "pending"` with a `requestId` while a bot worker completes the command. Call `get_meeting_control_request` with that `requestId` to check the result.
- `stop_meeting` can be used by the meeting creator or members with meeting-management permissions.

## Date range tips

- For preset My Meetings ranges, send `range: "all"`, `range: "today"`, or `range: "past_7_days"` and omit `startDate` and `endDate`.
- For explicit windows, send `range: "custom"` with `startDate`, and optionally `endDate`.
- Chronote rejects mixed inputs such as `range: "past_7_days"` with a manual `startDate`.

## OAuth scopes

- `meetings:read`: Required for server lists, meeting lists, meeting search and meeting summaries.
- `transcripts:read`: Required in addition to `meetings:read` for transcript text and transcript search.
- `meetings:start`: Required to start recordings through MCP.
- `meetings:stop`: Required to stop recordings through MCP.
- `get_meeting_control_request` requires the same signed-in user and scopes as the original command.

If a tool returns `insufficient_scope`, a client that supports OAuth step-up can ask you to approve the additional scope and retry. Chronote may require fresh browser approval. If your client does not support step-up, reconnect and approve only the scopes you need. If the client cannot request the needed scope, use the portal for that action.

## Access rules

Sign in with a Discord account that still belongs to the server and can browse it. The [server and meeting rules](../admin/setup-and-access.md#web-portal-access) apply to each saved meeting.

- By default, recorded attendees, the server owner and Administrators can read server meetings. Explicit reader roles and server choices can change the audience. A direct meeting link does not give an excluded portal user MCP access.
- Restricted tokens and service accounts also require an enabled channel permission rule, **View Channel** and **Connect** in voice, and **View Channel** and **Read Message History** in the notes channel. No attendance, Administrator or reader selection exception applies. They cannot read meetings limited to selected readers.
- For server meetings, the attendance filter uses the recorded roster. Being selected as a reader alone does not count as attending.
- Personal recordings have separate grants. A recording shared with your server can appear in your personal library while you remain a member, even if you cannot browse the server portal.
- Transcript access requires explicit transcript scope consent.
- A server's Transcript access setting can still make completed and live transcripts unavailable, even when the token has `transcripts:read`.
- Live status and transcript requests require current membership, portal access, **View Channel** and **Connect** on voice, and **View Channel** and **Read Message History** on the notes channel. Chronote checks again before returning a live result, including when you poll. A queued transcript becomes unavailable if the meeting ends or the server turns off transcript access.
- Starting a live meeting requires the authenticated Discord user to already be in the target voice channel.
- Stopping a meeting requires creator or meeting-management permissions.

[Service accounts](./service-accounts.md) use their bot’s current roles and channel permissions within the token’s server, channel and scope limits.
