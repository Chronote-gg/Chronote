---
title: Admin Guide
slug: /admin/setup-and-access
---

This guide covers server configuration, permissions, and operational best practices for Chronote administrators.

## Initial setup

After adding Chronote to your server ([Getting Started](/getting-started/)), configure these settings to improve meeting quality from the start.

### 1. Set server context

Server context is a description of your team, project, or organization that is included in every transcription and notes prompt. It helps the AI understand domain-specific conversations.

```text
/context set-server context: Backend engineering team at Acme Corp.
We build the Rocket API, a REST service for satellite telemetry.
Key projects: Rocket v3 migration, observability rollout.
```

Keep context concise and factual. Update it when your team's focus changes.

### 2. Set channel context

If different voice channels serve different purposes, add channel-specific context:

```text
/context set-channel channel: #design-reviews context: Weekly design review
meetings for the product team. Participants discuss UI mockups, user research
findings, and design system updates.
```

Channel context is combined with server context, so avoid repeating information.

### 3. Build a dictionary

In **Server Settings**, choose **Teach Chronote** and describe the exact names, acronyms, or jargon it should recognize. You can write naturally, for example: "It wrote John Smith, but his name is Jon Smythe. He works with us on Apollo." Chronote proposes structured entries for you to edit and approve. It does not save a proposal automatically.

You can also manage one exact term at a time from Discord:

```text
/dictionary add term: Kubernetes
/dictionary add term: LGTM definition: Looks Good To Me, a code review approval
/dictionary add term: Jira definition: Project management tool used for sprint tracking
/dictionary add term: Priya Patel definition: VP of Engineering
```

Terms are sent to speech recognition as keyword hints to help improve spelling accuracy. Definitions are included in the notes prompt to give the AI more context.

Only members with **Manage Server** can use the portal teaching flow. `/dictionary` retains its **Manage Channels** permission for existing Discord workflows. Both paths update the same server dictionary; the portal flow adds AI proposals and a separate human approval step.

### 4. Choose where controls and notes appear

In the portal's **Server settings**, set **Default notes channel** and save. Members with **Manage Server** can edit these saved settings. For a voice-channel exception, choose **Edit** beside that voice channel and select its **Notes channel**. The row shows the effective destination and whether it comes from the server default or a voice-channel override.

The notes picker remains available with auto-recording off. Choosing a notes channel never enables recording. **Reset to server default** removes a voice-channel override. Inherited channels follow later server-default changes; an explicit override stays put even when it currently equals the default.

For manual starts, Chronote uses the one-meeting `notes-channel` choice first, then the voice-channel override, then the server default. With none configured, it uses the text channel where the command was run. Auto-recording has no invocation-channel fallback and requires a configured destination.

The destination must be accessible to the starter, and Chronote must have permission to post there. A deleted or inaccessible destination blocks the start without falling back to another channel. Changing settings during a recording affects the next meeting. Its controls, processing updates and final notes stay in the destination selected at start.

**Chronote operator notices**, also in **Server settings**, lets Chronote post occasional service notices, such as incident updates, in the community updates channel (or, without one, the notes or system channel). It is on by default; turn it off to stop these notices, including the direct message to the server owner when Chronote cannot post in the community updates channel.

### 5. Configure auto-recording

Set up auto-recording so meetings are captured without anyone running `/startmeeting`:

```text
/autorecord enable voice-channel: #standup-voice text-channel: #standup-notes
  tags: standup, daily
/autorecord enable voice-channel: #all-hands text-channel: #meeting-notes
  tags: all-hands
```

Or enable it for every voice channel:

```text
/autorecord enable-all text-channel: #meeting-notes
```

After a manual recording, select **Set up auto-recording** on the delivered notes when the button is available. Review the voice and notes channels in the private confirmation and select **Enable auto-recording**. You need **Manage Channels** permission for setup. Select **Manage this rule** to open its settings in the portal, where editing requires **Manage Server**.

Auto-record starts when any user joins a configured voice channel. It ends when the channel empties. If the recording produces too little content, it is cancelled automatically instead of generating empty notes.

### 6. Choose which meeting artifacts viewers can access

In **Server Settings** -> **Meetings**, server admins (members with **Manage Server**) can control two independent settings:

- **Transcript access** controls completed transcripts, transcript timelines, shared meeting transcripts, live transcript links, and transcript retrieval through Remote MCP.
- **Audio recording access** controls the current viewer-facing audio delivery surfaces: recording playback and audio URLs in portal exports.

Both settings apply to past and future server meetings. Turning one off blocks new requests for that artifact. Summaries and notes can remain visible. Chronote periodically rechecks open streams. Previously issued storage links can still work until they expire. Recording, transcription, summary generation and storage continue. You can turn access back on later.

Chronote's automated notes generation and correction workflows can still use the stored transcript. The correction workflow does not return the transcript as an artifact, but its proposed notes change and diff can include details or wording from the transcript.

These controls do not apply to personal meetings and uploads, which remain controlled by the account owner. To request removal of stored audio or transcript data instead of limiting access, follow the meeting deletion process in the [privacy policy](/legal/privacy#how-long-we-keep-things).

## AI model settings

Chronote manages which AI models run transcription, notes, and other tasks.
Server settings still control options such as transcription language.

## Permissions model

### Bot permissions

Chronote needs these Discord permissions:

| Permission           | Scope          | Purpose                                        |
| -------------------- | -------------- | ---------------------------------------------- |
| View Channel         | Text channels  | Access the notes channel                       |
| Send Messages        | Text channels  | Post embeds, notes, and status updates         |
| Read Message History | Text channels  | Update meeting status and summary messages     |
| Embed Links          | Text channels  | Post meeting status, notes, and summary embeds |
| Connect              | Voice channels | Join voice channels to record                  |
| Speak                | Voice channels | Required by Discord for voice bot presence     |

### Command permissions

| Command         | Required permission | Notes                           |
| --------------- | ------------------- | ------------------------------- |
| `/startmeeting` | None                | User must be in a voice channel |
| `/autorecord`   | Manage Channels     |                                 |
| `/context`      | Manage Channels     |                                 |
| `/dictionary`   | Manage Channels     |                                 |
| `/ask`          | None                |                                 |
| `/tts`          | None                | Per-user preference             |
| `/say`          | None                | Must be in an active meeting    |
| `/billing`      | None                | Shows subscription status       |

The portal's **Teach Chronote** workflow requires **Manage Server**. It can propose terms from natural-language guidance and, when explicitly opened after a web notes correction, from up to 2,000 characters of the notes diff plus up to 2,000 characters from lexically matching transcript segments. Every entry requires human approval.

### Notes correction permissions

- **Manual meetings**: Only the meeting creator can accept corrections.
- **Auto-recorded meetings**: Anyone with Manage Channels can accept corrections.
- Both the original requester and authorized approvers can reject corrections.

### Web portal access

Sign in with Discord and open **Meetings**. The portal shows meetings you can read across your current servers and personal recordings. **Only meetings I attended** filters your own list. It does not change access for anyone.

By default, all current members can browse the portal. The **Recorded attendees** setting lets them open meetings they attended, including those where they took part through the voice channel’s chat. Attendees must be able to browse. A separate voice channel reader role or a selection on the meeting can add other readers. **The server owner and Discord Administrators can always open every server meeting in the web portal**, even if a meeting has its own reader list. They still follow the transcript and audio settings.

**After someone leaves, Chronote denies access to saved server meetings on the next permission check.** An export already in progress can finish. If someone rejoins, current roles, retained selections and recorded attendance can qualify them again. If your server explicitly disabled attendee access, it stays disabled. Existing meetings limited to selected readers keep those selections.

#### Choose the default audience

The owner and members with **Administrator** or **Manage Server** can change these settings in **Server Settings** under **Server access**, or on the first-meeting guide. Manage Server allows someone to change the audience, including to a group they belong to. It gives them access to settings even if they cannot browse meetings.

1. Choose **Who can browse the portal?** Allow all members, the owner and Administrators only, or people with any selected role. The owner and Administrators always qualify.
2. Choose whether **Recorded attendees** can read meetings. Keep **Who can qualify through channel permissions?** set to **Off** for the attendee-only default. To remove other grants, clear **Voice channel reader roles** in each affected channel and check **Manage access** on the meeting.
3. To let non-attendees qualify through Discord channel permissions, choose **Selected roles** or **All portal members**. Both options require portal access. They need **View Channel** and **Connect** on the voice channel, plus **View Channel** and **Read Message History** on the notes channel. A missing channel closes this route.
4. Review the warning and select **Save server access**. These rules apply to past and future meetings that follow defaults. Review any separate voice channel reader roles as well.

#### Give a role access to meetings in one voice channel

Edit the voice channel under **Server Settings**. Choose one or more **Voice channel reader roles** and select **Save reader roles**. You can do this with automatic recording off.

A member with any selected role and portal access can read **past and future** meetings held in that voice channel that follow defaults. They can qualify even if they cannot join the voice channel or read the notes channel. Deleting the original voice channel ends this route. Meetings limited to selected readers keep their own lists.

Check which roles members can assign themselves. Someone who receives a role later can gain access to older meetings. Renaming a role keeps its access. Creating a new role with the same name does not.

#### Restrict access to a saved meeting

The owner or a Discord Administrator can open a saved server meeting and select the lock icon (**Manage access**).

- **Add readers** keeps the defaults and adds the selected people or roles. To return to just the defaults, clear both selections in this mode.
- **Limit to selected people and roles** replaces attendance, voice channel roles and channel permissions. An empty selection leaves only the owner and Administrators.
- **Preview a member’s access** compares their current access with the draft. Check for other qualifying rules before removing a person or role. If verification fails, try again.
- Select **Save access**. Reopen **Manage access** and select **Copy meeting link** to copy the direct URL. A person or role chosen on this meeting can open it directly without channel permissions or portal browsing. They must still sign in and belong to the server. Forwarding the link grants no access.
- **Change server defaults** opens the server-wide settings.

Changing the mode, people or roles invalidates that meeting’s existing server share links. The direct meeting URL stays the same and checks the current rules each time. Limiting readers pauses further publication of that meeting. Switching back to **Add readers** does not repost notes by itself. A later edit, such as renaming the meeting, can restart publication to the meeting’s Discord notes channel.

#### Understand what remains visible

- **Discord posts** follow the permissions of the channel where they appear. Someone may be able to read the post even when the portal denies access. Check the posting destination before recording a private meeting.
- **Server share links** require sign-in, portal access and permission to read the meeting. Old public server meeting links no longer open. For a reader outside the portal audience, use **Copy meeting link** in **Manage access**.
- **Saved Ask answers** require access to every referenced meeting. Answers without recorded meeting references can be public when the server allows this.
- Changing access cannot recall copies people already received, downloaded or exported.
- Restricted Remote MCP clients and all service accounts need the portal audience and channel permission route. They cannot read meetings limited to selected readers. See [Remote MCP](../integrations/remote-mcp.md).
- Personal recordings keep their own ownership and sharing rules.

## Operational recommendations

### Channel organization

Use dedicated voice and text channel pairs for different meeting types. Check who can read the destination before recording. Chronote can use earlier notes when generating or regenerating summaries and answering aloud. People who cannot open the earlier meeting can still learn details from it.

For example, a new teammate joins a weekly call. Chronote can mention a decision from last week’s notes during the call or in this week’s summary, even when attendance is the only way ordinary members qualify. To keep a sensitive meeting out of future automatic context, choose **Limit to selected people and roles** on that meeting before the next call. Changing access cannot remove what people have already heard or received.

Give each group its own pair of channels.

- `#standup-voice` + `#standup-notes`
- `#design-review-voice` + `#design-review-notes`
- `#all-hands-voice` + `#all-hands-notes`

### Context maintenance

Review and update context when:

- Your team's focus or projects change.
- New team members join (add their names to the dictionary).
- You notice the AI consistently misunderstanding a topic.

### Tag strategy

Tags help organize meeting history and power the `/ask` command's filtering. Establish a consistent tagging convention:

- Use lowercase, short tags: `standup`, `retro`, `design-review`, `1-on-1`.
- Set default tags on auto-record rules so they are applied automatically.
- Edit tags after the meeting if you forgot to set them.

### Meeting minutes management

Each plan tier includes a weekly meeting minutes allowance. Monitor usage by watching for warning messages that appear when you approach the limit. Chronote warns when the server is near its cap and blocks new meetings when the limit is reached.

## Billing

On the [upgrade page](https://chronote.gg/upgrade), compare prices and choose
**Continue with Basic** or **Continue with Pro**. If you are signed out, that
action takes you through Discord sign-in and keeps your chosen plan and billing
period. Select a server you manage before continuing to checkout.

Open your server's Billing page in the portal to review its plan and usage. The
original payer must also have Manage Server permission to manage an existing
Stripe subscription. Other server managers cannot open the payer's Stripe account.

When your Billing page offers plan changes, choose a plan and review its exact
total before confirming. Upgrades to Pro take effect after payment. Switching
from monthly to annual starts a full new year, with credit for unused paid time.
A failed or incomplete payment leaves your current plan active. Use **Continue
payment** to resume the same change, or cancel it before choosing again.

Downgrades to Basic or Free and a change from annual to monthly within the same plan take effect at
your next renewal. You keep the plan you already paid for until that date.
Cancel a scheduled change before choosing a different plan.

Only one initial checkout can be in progress for a server. Choosing the same
plan again resumes it. Choosing a different plan, billing period or discount, or
starting a purchase as a different server manager, ends the earlier checkout and
opens a new one. If the earlier checkout was already paid, billing shows that
subscription instead. A checkout that was closed without paying no longer blocks
the billing page once it expires. If billing says the purchase needs review,
contact support before trying to purchase again.

Use billing management to update payment methods or view invoice history. If a
subscription has an unpaid invoice or a payment is still being settled,
resolve that payment before changing plans. Contact support if the original payer
cannot access billing or the server's billing information needs repair.

Checkout collects billing address details when Stripe needs them. If you are
purchasing for a business, enter its legal name in the optional business name
field. You can also enter a VAT or other supported business tax ID before paying.
These details are saved
in Stripe for future invoices. A business name does not require a tax ID.

The original payer can open **Manage billing** to update the billing name,
address and tax ID. Changes apply to future invoices, not invoices that have
already been finalized. Contact support for a company registration number or
missing details on an existing invoice.

Plan tiers affect weekly meeting minutes, the number of meetings searchable by `/ask`, and access to features like image generation.

Chronote may also grant a server a complimentary Basic or Pro plan. Comped servers see the granted plan and any public note on the billing page, but they do not see Stripe billing management until a paid subscription exists. Server admins can still start paying or upgrade from the billing page when they are ready.
