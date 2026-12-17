---
title: Service Accounts
slug: /integrations/service-accounts
---

A service account is a long-lived Chronote MCP token for an unattended agent. It exists because the normal MCP flow signs a person in through Discord in a browser, which a headless agent on a server cannot do.

A service account acts as a Discord bot that belongs to your server. **The default attendee-only rules block service account reads.** The bot needs permission under the server’s [portal and channel rules](../admin/setup-and-access.md#choose-the-default-audience) and in Discord.

## Why It Acts As A Bot

- The bot has its own Discord roles. The token cannot inherit a person’s meetings or access to other servers.
- The bot must qualify to browse the portal and use the channel permission route. The token’s scopes and optional channel allowlist further limit access.
- The bot cannot use attendance, reader selections or voice channel reader roles to qualify. Meetings limited to selected readers stay closed.
- Discord’s Administrator permission overrides channel restrictions. Even then the bot must satisfy the server audience, channel rule and token limits. Give it an ordinary role with just the permissions needed.

## Read Only

A service account can read meetings. It cannot start one, stop one, or watch a live one.

That follows from the identity rather than from policy. Starting a recording requires the caller to already be sitting in the target Discord voice channel, and a bot acting as a service account is never in voice. The live and control tools resolve a meeting inside Chronote's bot worker, which does not see a token's channel limits, so honoring them would let a channel-limited token reach a meeting outside its allowlist.

Use an interactive Discord sign-in for live control.

## Creating One

You need Administrator in the target Discord server, or to be its owner. This is stricter than the Manage Server permission most Chronote settings use, because a service account can read whatever its bot can read, and Manage Server does not by itself grant access to any particular channel. Administrator already reaches every channel, so it cannot hand out more than it holds.

1. Invite the agent's bot to your server if it is not already there.
2. Give that bot a role that can view and connect to the voice channels whose meetings the agent should read, and read message history in the matching notes channels.
3. In **Server access**, include that role in the portal audience and choose **Selected roles** under **Who can qualify through channel permissions?** Add the bot’s role. Check who else holds that role before saving, as this can expose older meetings to them.
4. In Chronote, open **Server settings** and find **Service accounts**. Choose the following options.
   - the bot's Discord user ID
   - a name you will recognize later
   - the scopes the agent needs
   - an optional channel allowlist
   - an optional expiry in days

The token is shown once, with a copy button. Chronote stores only a hash of it, so a lost token has to be revoked and replaced.

Members with Manage Server can see the list, but only an Administrator can create one.

## Scopes

Grant the narrowest set that does the job:

| Scope              | Allows                             |
| ------------------ | ---------------------------------- |
| `meetings:read`    | Listing meetings and reading notes |
| `transcripts:read` | Reading transcript text            |

`meetings:read` on its own is a useful tier: the agent gets meeting notes and summaries but never the raw transcript.

## Channel Allowlist

The optional channel allowlist narrows a token further, and only ever narrows. A meeting has to pass the bot's Discord permissions **and** be in an allowed channel.

Use it when you want a limit visible inside Chronote without restructuring Discord roles, or as a second layer in front of channels that hold sensitive material. It is not a substitute for Discord permissions, because it only constrains this one token.

## Scope Of A Token

Every service account token is pinned to the one server it was created in. `list_servers` returns only that server, and any call naming a different server is refused. This is enforced on the server side, not by the agent's configuration.

## Using The Token

Send it as a bearer token to the MCP endpoint. There is no browser step and no refresh cycle.

```json
{
  "mcpServers": {
    "chronote": {
      "type": "http",
      "url": "https://api.chronote.gg/mcp",
      "headers": {
        "Authorization": "Bearer ${CHRONOTE_SERVICE_TOKEN}"
      }
    }
  }
}
```

Keep the token in your agent host's secret store, not in a repository.

Prefer `list_meetings` with `serverId` over `list_my_meetings`. `list_my_meetings` defaults to meetings the caller attended, and a bot never attends one.

## Revoking

Revoke a service account from the same **Server settings** card you created it on. Revocation is immediate. Setting an expiry gives you a backstop if a token is forgotten.

Removing the bot from the server cuts off access. If you remove one role, check whether any other role can still qualify.
