---
title: Features
slug: /features
---

This page is a reference for every Chronote command and feature. Each section describes what the feature does, how to use it, and what to expect.

## Server plans

Basic is the recommended starting point when upgrading a Free server. You can
still select Pro directly. Compare plans in your server's Billing page or on the
[upgrade page](https://chronote.gg/upgrade).

Monthly billing is selected by default. Switch to Annual to see the full yearly
charge and any savings compared with twelve monthly payments. Savings labels
reflect the available prices. Choose **Continue with Basic** or **Continue with
Pro** to open checkout for that plan. One subscription covers the server.

### Basic introductory pricing

When an introductory offer is available for your server, Basic costs $6/month
for the first three months, then $10/month. Annual Basic costs $60 for the first
year, then $100/year. Annual billing is one yearly payment. Prices are in US
dollars. Tax may apply. Subscriptions renew automatically unless canceled.

Each server can use the monthly offer once and the annual offer once. Using one
does not consume the other, and you can use them in either order. Leaving an
introductory plan ends that offer. Returning to it does not restart the discount.
Regular paid subscriptions and complimentary access
do not consume either offer. Changing payer or canceling does not reset a used
offer. The available offer is shown for the selected server before checkout.
Pro pricing is unchanged. Introductory pricing cannot be combined with another
promotion. If you entered a code, choose the introductory offer or that promotion
before checkout. Any enrollment cutoff is shown with the offer terms. After the
deadline, the offer no longer applies to new purchases. An existing checkout
reservation keeps its agreed price while the reservation remains valid. If no
cutoff is shown,
enrollment remains open while the offer is available.

When plan changes are available, review the total in Billing before confirming.
Pro uses its regular price, with credit for unused paid Basic time. A monthly
to annual change starts a full new year after payment. Downgrades and annual to
monthly changes within the same plan start at the next renewal. You can cancel a scheduled change
before it takes effect. An introductory discount on another server does not
prevent these changes.

Billing shows the verified renewal date and rate for an existing subscription.
If renewal is off, it shows when paid access ends. Where **Turn renewal back on**
is available, the original payer can accept the displayed terms to keep that
same subscription. A pending result stays visible while Chronote checks it.
Unsupported subscriptions use **Manage billing** for review in Stripe.

**Payment history** holds past payment amounts and coverage dates. The original
payer can use **View invoices and receipts** to open Stripe. Manage Server
permission alone does not grant access to another person's billing account.
After a subscription ends, **Get Basic again** starts a new purchase using the
selected monthly or annual period. It does not reset a used introductory offer.
Returning from Stripe takes you back to the same server's Billing page.

| Limit                             | Free                        | Basic                       | Pro                         |
| --------------------------------- | --------------------------- | --------------------------- | --------------------------- |
| Recording time per rolling 7 days | 4 hours                     | 20 hours                    | No weekly limit             |
| Maximum meeting length            | 90 minutes                  | 2 hours by default          | 2 hours by default          |
| Meetings eligible for Ask         | Accessible retained history | Accessible retained history | Accessible retained history |

Selected Basic and Pro servers in the four-hour pilot can record up to 4 hours
per meeting. Basic keeps its 20-hour recording allowance per rolling seven days.

Ask uses the same accessible retained history on every plan when search is
enabled. Review available billing changes before confirming payment.

When temporary complimentary access expires, the remaining plan gets a fresh
weekly recording allowance. Recordings started before that expiry do not use
the fresh allowance, including a meeting still running when access expires.
Your recording history stays intact. An overlapping or continuous renewal at
the same or a higher tier keeps access continuous without another reset.
After seven days, the usual rolling-week calculation applies.

After a successful meeting, eligible Free servers may see an **Upgrade** button
beside **Open in Chronote** and below the final notes embed. The reminder shows
recorded time across saved meetings and invites you to get more recording time
and help keep Chronote running. Totals display in
minutes through 60 minutes, then in hours. It opens plans with that server and Basic selected;
sign in with an account that can manage the server to buy. These reminders appear
no more than once every seven days per server. Paid and complimentary servers,
unsuccessful meetings, and servers using the separate billing-change flow do not
receive this reminder.

## Slash commands

### `/startmeeting`

Starts a recorded meeting in the voice channel you are currently in. You can also right-click yourself, Chronote, or someone in your voice channel and select **Apps** -> **Start meeting** to start without context or tags.

| Option    | Required | Description                                |
| --------- | -------- | ------------------------------------------ |
| `context` | No       | Describe the meeting topic (max 500 chars) |
| `tags`    | No       | Comma-separated tags (max 500 chars)       |

**Requirements**: You must be in a voice channel. The bot needs Connect and Speak permissions in that voice channel, and View Channel, Send Messages, Read Message History, and Embed Links in the text channel. No other meeting can be active in the server.

**Output**: A "Meeting Started" embed with End Meeting and Edit Tags buttons. If the portal is configured and the server allows transcript access, **Open meeting** takes you to the meeting details. The transcript updates there during the recording, and the same details show the saved notes after processing.

### `/autorecord`

Configures automatic recording for voice channels. Requires **Manage Channels** permission.

| Subcommand    | Options                                 | Description                            |
| ------------- | --------------------------------------- | -------------------------------------- |
| `enable`      | `voice-channel`, `text-channel`, `tags` | Auto-record a specific voice channel   |
| `disable`     | `voice-channel`                         | Stop auto-recording a specific channel |
| `enable-all`  | `text-channel`, `tags`                  | Auto-record every voice channel        |
| `disable-all` | (none)                                  | Turn off server-wide auto-recording    |
| `list`        | (none)                                  | Show all auto-record rules             |

When auto-record is enabled, Chronote starts recording automatically whenever someone joins the configured voice channel. Notes are posted to the specified text channel.

After a meeting is explicitly ended, auto-record is suppressed for that channel until it fully empties, preventing an immediate re-recording loop.

### `/context`

Manages context that is injected into transcription and notes prompts. Requires **Manage Channels** permission.

| Subcommand      | Options                    | Description                              |
| --------------- | -------------------------- | ---------------------------------------- |
| `set-server`    | `context` (max 2000 chars) | Set server-wide context                  |
| `set-channel`   | `channel`, `context`       | Set context for a specific voice channel |
| `view`          | `channel` (optional)       | View current context settings            |
| `clear-server`  | (none)                     | Remove server-wide context               |
| `clear-channel` | `channel`                  | Remove context for a channel             |
| `list`          | (none)                     | List all context settings                |

Context helps the AI understand your domain. For example, setting server context to "Backend engineering team at Acme Corp working on the Rocket API" tells the model what kind of conversations to expect.

Context stacks: server context applies to all meetings, channel context applies to meetings in that channel, and meeting context (from `/startmeeting`) applies to that specific meeting.

### `/dictionary`

Manages a glossary of terms that guide speech recognition and are added to the notes and cleanup prompts. Requires **Manage Channels** permission.

| Subcommand | Options                                                       | Description                     |
| ---------- | ------------------------------------------------------------- | ------------------------------- |
| `add`      | `term` (max 80 chars), `definition` (optional, max 400 chars) | Add or update a term            |
| `remove`   | `term`                                                        | Remove a term                   |
| `list`     | (none)                                                        | List all terms (up to 20 shown) |
| `clear`    | (none)                                                        | Remove all terms                |

All responses are ephemeral (visible only to you).

Dictionary terms are sent to speech recognition as recognition hints, terms only and up to 20 per audio snippet, so names and jargon are spelled correctly in the transcript. Definitions are not sent to speech recognition; terms and definitions are included in the notes and cleanup prompts. Keep the dictionary to terms people actually say: a long list of similar-sounding names makes recognition worse, not better.

Members with **Manage Server** can also open **Server Settings** -> **Teach Chronote** and describe the vocabulary in ordinary language. Chronote creates temporary proposed entries and short descriptions, but no entry is added to the server dictionary until the member reviews the batch and approves that entry. Possible conflicts and proposals without an exact spelling start unchecked.

After a member with **Manage Server** applies a notes correction in the web portal, Chronote offers an optional **Teach Chronote from this correction** step. Clicking **Review terms** sends the member's instruction, up to 2,000 characters of the notes diff, and up to 2,000 characters from lexically matching transcript segments to OpenAI. Applying the notes correction alone never changes the dictionary.

**Examples of useful dictionary entries:**

- `Kubernetes` (no definition needed, just ensures correct spelling)
- `LGTM` with definition `Looks Good To Me, a code review approval`
- `Jane Smith` with definition `Engineering manager, backend team`

### `/ask`

Ask natural-language questions about past meetings.

| Option     | Required | Description                                                |
| ---------- | -------- | ---------------------------------------------------------- |
| `question` | Yes      | Your question                                              |
| `tags`     | No       | Filter by tags                                             |
| `scope`    | No       | "Guild" (default, searches all channels) or "Channel only" |

Chronote searches your meeting history and generates an answer with citations linking to specific meetings. Every plan can search the same accessible retained history when search is enabled. Coverage notices identify indexing that is still catching up. During rollout, a **Recent history mode** notice means Ask uses up to 25 recent meeting candidates plus any meetings you explicitly selected; full-history search is not enabled yet.

### `/tts`

Controls text-to-speech for chat messages and TTS-only voice sessions.

| Subcommand        | Options                               | Description                                      |
| ----------------- | ------------------------------------- | ------------------------------------------------ |
| `enable`          | (none)                                | Your chat messages are spoken aloud              |
| `disable`         | (none)                                | Stop speaking your messages                      |
| `voice`           | `voice` (pick from list or "default") | Choose a TTS voice                               |
| `prefix`          | `mode`                                | Choose when your spoken name prefixes TTS output |
| `nickname`        | `name`                                | Set a spoken TTS name                            |
| `clear-nickname`  | (none)                                | Reset your spoken TTS name                       |
| `volume`          | `percent`                             | Set your personal TTS playback volume            |
| `enable-channel`  | `voice-channel`, `text-channel`       | Enable automatic TTS-only startup for a channel  |
| `disable-channel` | `voice-channel`                       | Disable automatic chat-to-speech for a channel   |
| `stop`            | (none)                                | Stop current playback or a TTS-only session      |

When enabled during a recorded meeting, any message you send in the meeting text channel is spoken aloud in the voice channel. TTS that plays during a recorded meeting is included in the meeting recording and transcript.

When TTS-only startup is enabled, Chronote can join a voice channel to speak chat messages without starting a recorded meeting. TTS-only sessions do not record audio, transcribe speech, save chat logs, generate notes, or create meeting artifacts. They end automatically when the voice channel empties or after a period without spoken TTS activity.

Chronote may enforce a monthly chat-to-speech message cap for your server's plan. When the cap is reached, `/say` and automatic chat-to-speech stop accepting new messages and show an upgrade prompt.

### `/whois`

Shows a user's Discord name and spoken TTS settings, including spoken name, voice, prefix mode, volume, and chat TTS opt-out state. The response is visible only to you.

### `/say`

Speak a single message aloud in the meeting voice channel.

| Option    | Required | Description       |
| --------- | -------- | ----------------- |
| `message` | Yes      | The text to speak |

Unlike `/tts enable`, this is a one-shot command. If no recorded meeting is active and TTS-only startup is enabled for the channel, `/say` starts a privacy-safe TTS-only session automatically. The same monthly chat-to-speech cap applies to `/say` messages.

### `/leave`

Disconnects Chronote from the active voice channel.

For TTS-only sessions, `/leave` makes Chronote leave immediately after the normal permission check. For recorded meetings, `/leave confirm:true` is required because leaving ends the recording and starts normal meeting processing.

### `/billing`

Manage your server's Chronote subscription. Opens the Stripe billing portal for plan management.

### First-meeting guidance

The installer DM, empty server library and [first-meeting guide](https://chronote.gg/join) explain how to record and find your notes. `/onboard` is retired. Old wizard controls open the portal without changing settings. Context, dictionary and auto-recording setup remain available through their existing commands and Server Settings.

## Button interactions

These buttons appear on meeting embeds:

| Button             | When it appears       | What it does                                         |
| ------------------ | --------------------- | ---------------------------------------------------- |
| End Meeting        | During active meeting | Stops recording and begins processing                |
| Edit Tags          | During and after      | Opens a modal to edit meeting tags                   |
| Live Transcript    | During active meeting | Links to the real-time transcript on the web portal  |
| Open meeting       | After meeting ends    | Links to the saved meeting in the web portal         |
| Helpful            | After meeting ends    | Positive feedback on notes quality                   |
| Needs work         | After meeting ends    | Negative feedback on notes quality                   |
| Suggest correction | After meeting ends    | Opens the notes correction flow (see below)          |
| Rename meeting     | After meeting ends    | Opens a modal to rename the meeting                  |
| Generate Image     | After meeting ends    | Creates a DALL-E image from the meeting (plan-gated) |

## Action items

Chronote aims to capture explicit assignments and volunteered follow-ups with
stated owners and deadlines. Suggestions and conditional plans should retain
their qualifiers, and completed work should remain marked complete.

Review the notes and use [Suggest correction](#notes-correction-flow) when a task
is missing or inaccurate.

## Mentions in notes

Chronote writes notes that refer to people and groups using Discord mentions, so an assignment reads as the actual person or team rather than a guessed name.

- Individual assignments use a member mention, for example when one person owns a follow-up.
- Group assignments use a role mention, for example when the transcript says all moderators or the whole design team should do something.
- Chronote only mentions members who attended and roles that exist in your server, and it never produces an `@everyone` or `@here` mention. Mentions in generated notes are checked against those lists before the notes are saved, so a mention is never a guess.

Mentions inside meeting notes are display-only. Discord does not send notifications for mentions in an embed, so nobody is pinged when notes are posted.

In the web portal, shared links, Notion exports, and Markdown exports, mentions are shown as readable names instead of raw ids.

## Notes correction flow

1. Click **Suggest correction** on a meeting summary.
2. A modal appears with a text field. Describe what should change (up to 1500 characters). For example: "The decision was to use PostgreSQL, not MySQL" or "Add the action item for Jake to update the API docs."
3. Chronote reads the saved transcript and current notes, then generates a minimal correction. A line diff is shown.
4. An authorized reviewer clicks **Accept & update** or **Reject**.

**Who can approve**: The meeting creator for manual meetings. Anyone with Manage Channels for auto-recorded meetings.

Accepted corrections:

- Replace the notes embeds with updated content.
- Increment the notes version (shown in the footer as "v2", "v3", etc.).
- Record the editor and suggestion in the history.
- In the web portal, offer an optional dictionary-teaching step to server admins. It is never automatic, and every proposed term still requires approval.

Each correction is instructed to use the transcript as ground truth and keep edits minimal. Review the proposed diff before applying it; model output is not treated as guaranteed fact.

If a server has disabled transcript access, Chronote's automated correction workflow still uses the stored transcript for this check. It does not return the transcript as an artifact, but the proposed notes change and diff can include details or wording from the transcript.

Corrections can also assign work to a member or a role. Asking for something like "assign this to the moderators" produces a role mention, the same way generated notes do. Existing mentions in the notes are preserved, and a correction can only mention members who attended and roles that exist in your server, so it cannot invent one.

## Saved notes and Discord updates

Saving an edit, importing notes, approving a correction, or renaming a published meeting saves the current meeting record first. Chronote then updates its recorded Discord posts automatically. Keep your saved notes open while the status refreshes:

- **Saved. Updating Discord.** Your changes are saved and Discord delivery is pending.
- **Saved. Discord is up to date.** Discord has acknowledged and verified the current update.
- **Saved. Discord update needs attention.** Your changes remain saved, but delivery needs review.
- **Saved. Publication is on hold.** Your changes remain saved behind an existing publication hold.

A personal meeting without a Discord destination shows **Saved.** It does not claim a Discord update.

Use the existing meeting editing permissions. A conflict means another edit won; refresh the meeting and review the current notes before saving again. An acknowledged correction does not need to be generated or approved again while Discord is pending.

Chronote waits when Discord requests a delay and retries known failures within a bounded limit. An uncertain delivery or a missing recorded post needs review; Chronote does not automatically recreate missing posts. Ask a server manager to check destination access when needed. Editing a held meeting does not release its publication hold.

The revision shown is the saved meeting revision. A last verified captured update can describe older work while newer changes are pending. Notion export and its controls have their own status.

## Play a passage from the transcript

Open a saved meeting in the portal and find the speaker's words in the timeline. Select **Play from here** beside the passage to hear that part of the full recording. The control appears when you have access to the recording and the passage has a playback time.

## Server artifact access

Server admins with **Manage Server** can independently disable viewer access to meeting transcripts and audio recordings from **Server Settings** -> **Meetings**. The controls apply to past and future server meetings, including shared pages and Remote MCP transcript retrieval. Summaries and notes remain available.

These are access controls, not recording or deletion controls. Chronote still records and transcribes meetings, generates summaries, stores the artifacts, and can make them available again if a server admin re-enables access. Disabling access blocks future retrieval through Chronote, but cannot recall downloaded copies. An issued audio URL remains usable for up to 15 minutes, and an already-open live transcript stream stays connected until the meeting ends or the viewer disconnects. Personal meetings and uploads remain controlled by their owner.

## Importing external notes

If you took notes in another app, open the meeting in the web portal and choose **Import notes** from the notes actions menu.

Imported notes can:

- Replace the current Chronote notes.
- Append under an **Imported notes** section.
- Include an optional source name and URL for traceability.

Imports are saved as a new notes version. The meeting shows the separate [Discord update status](#saved-notes-and-discord-updates).

## Exporting notes to Notion

Open a meeting in the web portal and choose **Export to Notion** from the notes actions menu. If Notion is not connected yet, Chronote starts the Notion authorization flow first.

After export, Chronote stores the Notion page link on that meeting for your user account. If Chronote notes are edited later, choose **Sync latest to Notion** to replace the Notion page content with the newest Chronote notes version.

Server managers can configure automatic Notion export from **Server Settings** -> **Notion integration**. Choose a shared destination page, turn on automatic export, and optionally limit exports to selected voice channels or tags. Meeting viewers can open the automated Notion page from the meeting detail when they have access to the Chronote meeting.

You can also configure personal Notion automation from **Personal Settings**. Personal automation exports personal uploads and other personal meetings to your Notion destination. Shared viewers can export their own manual copy, but only the personal meeting owner can manage or retry owner automation.

If automated export fails because Notion access was revoked or the destination is unavailable, Chronote keeps the automation setting and shows the latest error in Personal Settings, Server Settings, and the Library. A server manager can reconnect Notion, choose a new destination, or retry the export from the meeting actions.

Chronote remains the source of truth. Notion export and sync are one-way from Chronote to Notion.

## Meeting image generation

After a meeting ends, click **Generate Image** to create a DALL-E-generated visual summary. The image is based on the meeting transcript and context.

This feature requires a Basic plan or higher.

## Web portal

The Chronote web portal provides a browser-based interface for:

- Browsing meeting history with search and filters.
- Viewing **My Meetings** as your portal home, with All time results, a **Load more** control for older meetings, and direct links to meetings across servers you can access.
- Uploading personal audio or video files for transcription and notes.
- Configuring personal Notion automation from **Personal Settings** for uploaded and personal meetings.
- Reading full transcripts and notes.
- Sharing meeting links with teammates.
- Suggesting and applying notes corrections.
- Importing Markdown or plain-text notes from another app.
- Managing server settings (context, dictionary, auto-record, Notion automation).

Access the portal from the **Open in Chronote** button on any meeting summary, or open the portal directly to start from **My Meetings**. The sidebar separates **Personal** flows from **Server** flows: use **My Meetings**, **Upload Media**, and **Personal Settings** for account-owned work, then choose a server in the **Server** section before opening Library, Ask, Billing, or Server Settings. Use **Support** in the portal sidebar to email Chronote support.

### Starting a question in Ask

Choose a server and open **Ask**. A new chat shows meetings available
to Ask and example questions you can edit before sending. Choose **Add to
context** on a meeting card to include it with your next question without leaving
the page. Remove its chip above the input to leave it out. Choose **Add meeting
context** to search titles, summaries and notes in the meeting picker. Ask reads
complete current notes and can investigate transcripts within selected meetings,
subject to your current access and server transcript settings.

Ask searches accessible retained history on every plan when search is enabled.
Search can show a partial-coverage notice while indexing catches up. Missing
results during that time do not prove that a meeting does not exist.

## Personal media uploads

Use **Upload Media** in the web portal to turn an existing audio or video file into a personal Chronote meeting.

1. Open the portal and choose **Upload Media** from the sidebar, or **Upload media** from **My Meetings**.
2. Choose an audio or video file.
3. Optionally add a title and comma-separated tags.
4. Click **Upload and process**.
5. Keep the page open until the upload finishes. Chronote will continue processing after the file is received.

When processing completes, the meeting appears in **My Meetings** under your personal workspace. Uploaded personal meetings are owned by your Chronote account, not by a Discord server.

Chronote detects the spoken language of uploads and Chronote Desktop recordings, so a meeting held in a language other than English is transcribed in that language rather than forced into English. Discord voice meetings detect the spoken language the same way unless a server pins one, described in [Discord meeting notes](/discord-meeting-notes/#transcription-language).

## Chronote Desktop recordings

Chronote Desktop records a personal meeting directly from a Windows computer. It captures your microphone as **Me**, captures system audio as **System/Other**, saves sealed local audio segments while recording, uploads those segments to Chronote, and creates a personal meeting in **My Meetings**.

Once speaker separation is enabled, the other people on the call appear as **Speaker 1**, **Speaker 2** and so on in place of **System/Other**. The labels are assigned automatically by voice and stay consistent within one recording, but they can be wrong and they are not names. **Me** is always your microphone. Use headphones so other people's voices stay out of your **Me** track. A recording falls back to the single **System/Other** label when speaker separation is unavailable for it, for example a recording made before speaker separation was enabled.

Chronote Desktop is a Windows-only beta. Any Chronote account can sign in and upload. This guide describes the Studio interface. Some controls depend on your build and the features available on your server.

1. Open Chronote Desktop.
2. Choose **Sign in with Chronote**. Check the permissions in your browser and choose **Connect**, then return to Desktop. If you closed the tab, choose **Cancel sign-in** in Desktop and try again. Chronote cannot tell which program on your computer opened the page, so only approve a request you just started.
3. If you see **Checking…**, wait for Desktop to finish opening. If it can’t check the recorder, choose **Check recorder**. Desktop returns to any recording already in progress. For a new recording, choose a microphone and system output, or keep the defaults. Give the meeting a title and add comma-separated tags if you like.
4. Choose **Record**. Wait for **Starting…** to change to **Stop and upload**. Check the timer and the **Mic** and **System/Other** meters. The activity view shows the last 20 seconds of input levels. You can open another meeting while you record.
5. To change the title or tags while recording, open **Details**. Separate tags with commas. Choose **Save details** and wait for **Saved on this computer**. This works offline. **Revert** discards unsaved edits.
6. Choose **Stop and upload**. Desktop uses the last saved title and tags. While you see **Stopping recording**, Desktop may still be capturing audio. **Recording stopped** confirms both inputs have stopped. You can minimize Desktop while it uploads. Keep Desktop open until you see **Upload received** or **Preparing notes**. Processing continues in Chronote after that.
7. Choose **View notes** when processing finishes. If you browse another meeting while you wait, you can choose **View progress** to return or **View notes** when they’re ready. Opening the finished meeting from the list also clears the update. Dismissing the update leaves your current meeting open. For a long recording, choose **Check again** on the recorder to refresh the status. You can also open the meeting later from **My meetings**.

After the first audio segments finish, the counter under the timer shows how many uploads Chronote has confirmed. If you see **Upload delayed**, you can keep recording. Desktop keeps the audio on your computer and retries when you stop.

You can record without joining a Discord voice channel. A personal recording gets its final transcript and notes after upload. If you try to close the window while recording, choose **Keep recording** or **Stop and upload**.

### Read along while recording

On builds with **Show captions**, choose it during a recording, then select **Turn on captions**. Windows uses English (US) speech recognition on your computer. The draft starts with the next words it hears. It can miss words or take a few seconds to catch up.

- **Me** is your microphone. **System/Other** includes everyone on the system track. Numbered speakers may appear later in the final transcript.
- Scroll up to read earlier lines. Select **Jump to live** to follow the conversation again. Choose **Audio** to check both inputs.
- To clear the draft, choose **Local draft** or the caption icon, then **Turn off and clear**. This keeps the recording going.

Captions can work offline. If Windows speech recognition is missing or busy, you can keep recording. The draft disappears when you stop. Chronote still uploads the audio to prepare your final transcript and notes.

### Choose a layout

**Studio** shows recent meetings and Discord servers in the sidebar. **Focus** gives the transcript more room. **Compact** shrinks the window. Choose **Keep on top** to keep Compact above the other windows. You can reload the window without losing your layout or pin. Use the menu button to reach the sidebar in a smaller window.

### Upload an existing recording

1. Finish any recording in progress. Choose **Upload media** and then **Choose file**. You can use an MP3, M4A, WAV, MP4, MOV or WebM file up to 500 MB. Only upload media you have permission to use.
2. Check the file name. Optionally add a title of up to 100 characters and up to 20 comma-separated tags, each up to 50 characters.
3. Choose **Upload and process**. Keep the window open until Chronote confirms the upload. Your original file stays on your computer.
4. Choose **View notes** when processing finishes.

If you see **Check original upload**, use it to check whether Chronote received the file. If you restarted the app, check **My meetings** before uploading again. You can also choose **Upload in browser**.

### Find a meeting

Open **My meetings** to browse the personal and Discord meetings you can access. Use **Filters** to narrow the list by workspace, dates, tags, attendance or archive status. To filter by channel, choose a Discord server first. For tags, enter one or more separated by commas and choose **Apply tags**. A meeting must have every tag you entered. **Search loaded meetings** filters the current list on your computer. Choose **Load more** to include another page. Select **Open Chronote meetings** from the list to carry your search and filters into the browser.

After opening a meeting from the list, choose the back arrow or press **Alt+Left** to return to the same row. Your filters and loaded pages stay in place. If the meeting leaves the list, focus returns to search. For Discord meetings, the header shows the server and channel when available and space allows.

Press **Ctrl+K** or choose the search icon next to **Personal**. Type part of a meeting name, channel or tag, or paste a Chronote meeting link. Choose a result with **Up** or **Down** and press **Enter**. **Esc** closes the picker.

If you see **Search notes**, you can search saved titles, summaries and notes across all dates. Choose a workspace and whether to include archived meetings. Other list filters stay in the list. Your words go to Chronote’s search provider when you choose **Search**. **Load more results** runs the next page. Results can be incomplete. Open a result to check the current notes.

A link to a saved transcript opens at the selected line if you still have access. If the line has changed, use **Ctrl+F** to find the text.

If you paste a live Discord link and the call isn't already in your list, choose **Find in Desktop** or press **Enter**. Desktop checks recent meetings on that server without changing your filters. If the meeting has ended, you can still open the saved notes when they're ready. For an older call, choose **Open live meeting in browser**.

Open a meeting to read **Notes**, **Transcript** or **People**. On a wide window, choose **Side by side** to compare notes with the transcript. If you make the window narrower, Desktop keeps the pane you used most recently.

- Press **Ctrl+F** in **Notes** or **Transcript** to find words. In **Side by side**, click the pane you want to search first. Use **Enter** for the next match, **Shift+Enter** for the previous match and **Esc** to close.
- Transcript search also finds speaker names. Use **Jump to chapter** to find a passage without starting playback.
- Choose **Filter transcript** to narrow the list by speaker or event type. **Copy matches** copies just the visible lines.
- In **People**, choose a voice to see its lines. Numbered speakers are automatic labels for voices within one recording. They can be wrong.
- Select a timestamp in a saved transcript to copy a link to that line. Use **Up** and **Down** to move between timestamps. Use **Copy meeting link** in **Notes** or **People** to link to the whole meeting. Both links keep the existing access rules.
- In **People**, **Link access** shows who can open a copied link. For a personal meeting you own, choose **Manage sharing** to review the list.

Open an active Discord meeting to follow its live transcript. Scroll up to pause automatic scrolling. Choose **Jump to live** to catch up. Server settings control transcript and audio access.

If live updates pause, Desktop clears the text. Choose **Retry** to check the call again. If you see **Transcript access is off**, you can still read any notes the server lets you see. Your own Desktop recording continues while you follow a Discord call.

Leave the meeting open while Chronote prepares the notes. When they're ready, the default view switches to **Notes**. If you chose a different tab, you stay on that tab. Choose **Refresh meeting** if automatic checks pause.

### Ask about meetings

Choose **Ask Chronote** and check the selected Discord server. To start with a particular meeting, open a finished Discord meeting and choose **Ask** by its title. Ask can use other meetings you can access in that server. Personal recordings stay out of Ask.

The first time you use Ask, sharing or corrections, approve that action in your browser with the same Chronote account. Return to Desktop to finish. Approval alone won’t send a question or change a meeting. Choose **Cancel request** to keep your existing access. On older builds, use **Open in Chronote** for actions you don’t see.

1. Check the attached titles. **Attach meeting** lets you choose up to three completed meetings. Use the **×** beside a title to remove it.
2. Type a question or choose a suggestion. Press **Enter** to send or **Shift+Enter** for a new line. **Stop reply** leaves a recording in progress.
3. Choose a citation to open its meeting. **Back to Ask** returns to the conversation. Switching servers keeps each server’s draft and attachments separate. If the connection drops, choose **Check reply** when available or look in **History** before sending again.

Open **History** to search your chat titles, find conversations shared with you or restore an archived chat. In your own private chat, use the pencil button to change its title or archive it.

- Choose a message’s timestamp to copy a link to it on the website. This keeps the current access rules. Use **Share** if someone else needs access.
- To rate a reply in your own active chat, choose a thumb, add an optional comment and choose **Send feedback**. Chronote links the feedback to your account and the answer. Choose **Cancel** to discard the comment.
- To save a conversation you own, finish any recording or upload first. Choose **Export chat**, select **Plain text** or **Chat data** (JSON), then choose **Save a copy** and a new file name. Both formats include saved questions, answers and timestamps. JSON also includes citations. Unsent drafts stay out of the file.

### Share a meeting or chat

**Personal meetings.** Open a meeting you own and choose **Share**. Add a Discord user ID or choose **Server** and select a server. Sharing with a server gives all its members access. Check the people and servers under **Review changes**, then choose **Save sharing**. Use **Copy meeting link** to send them the link. Removing someone won’t remove access they still have through a server.

**Discord meetings.** Choose **Share** and select an audience. A server link requires sign-in and access to the channel. Anyone with a public link can see the shared notes, attendee names and any available transcript. The link excludes audio. Choose **Review change**, confirm the audience, then **Copy share link**. **Replace link** invalidates the old link. To turn the link off, select **No share link**, then **Review change** and **Revoke link**.

**Ask chats.** Choose **Share** in your own chat. Approve **Allow chat sharing** separately. Review the audience before sharing the entire conversation, including your questions and answers. A server chat can appear in other members’ **Shared** list. For a public chat, anyone with the link can read it. Choose **Private** and confirm **Stop sharing** before continuing the chat in Desktop. Sharing it again can reactivate an old link.

Server settings can limit sharing. If Desktop can’t confirm a change, reload the sharing list or conversation and check the current audience first. Revoking a link cannot remove copies someone has already saved.

### Correct meeting notes

1. In a finished meeting, choose **Suggest a correction**. Describe what needs to change and choose **Generate proposal**. Chronote uses the notes and any saved transcript, even if you can’t view the transcript.
2. Review **Changes** and **Proposed notes**. In a narrow window, choose **Current notes** to compare the original. **Revise request** keeps your instructions so you can edit them. Leaving without applying the proposal keeps the original notes.
3. Choose **Apply correction** to save. A correction can also update existing Discord posts and connected exports. If the Discord update is pending, choose **Check again** to refresh its status without applying the correction a second time.

A proposal expires after 15 minutes. If the notes changed or Desktop couldn’t confirm a save, reload the notes before trying again.

### Edit a personal meeting

Open a finished personal meeting you own. Choose **Manage** or the pencil button. The first time, choose **Allow changes** and approve the request in your browser using the same account. If you only need to read or listen, you can skip this step. Choose **Cancel request** in Desktop to stop waiting and keep your current access.

- **Rename meeting** changes the title. Use up to five words with letters A to Z, numbers and spaces.
- **Edit tags** shows the current tags. Separate new tags with commas. Select a tag to remove it. Choose **Save tags** to update the meeting. If you empty the field and save, the meeting keeps its notes and loses all its tags.
- **Edit notes** opens the current notes. **Append notes** adds a section below them. **Preview** opens at the new section so you can check it and scroll up to read the earlier notes. Anyone with access can see your changes, and the notes may sync to a connected Notion page.
- **Archive meeting** moves the meeting out of the active list. Find it under **Filters** in **My meetings**, then choose **Manage** and **Restore meeting** to bring it back.

To bring in notes from another app, open **Edit notes** or **Append notes**, then choose **Open file**. Select a UTF-8 Markdown or text file up to 30 KB. Review the text, then choose **Use text**. If your draft already has text, choose **Replace draft** or **Add below draft**. Canceling keeps your draft.

Under **Source (optional)** you can add a name and a web address. Chronote keeps them with the saved version. When you append notes, readers also see the source above the new text. Choose **Preview** to check the combined notes, then **Save notes** or **Append notes**. The combined notes must fit within 30 KB. The original file stays on your computer.

If someone edited the meeting first or you lost the connection while saving, choose **Copy draft** if you have text to keep. Choose **Refresh meeting** and check what was saved before making further changes. Drafts only stay in the editor while it is open.

### Save a copy

After recording, open a finished meeting and choose **Export meeting**. In a small window, look for the download icon next to Refresh.

- **Notes** saves the summary and notes as Markdown.
- **Transcript** saves all available lines and timestamps as plain text. For a Discord meeting this can include chat and meeting events. To copy only filtered lines, use **Copy matches** in the transcript.
- **Meeting data** saves meeting details, attendees and notes as JSON. Select **Include transcript** to add the timeline.

Choose **Save a copy** and pick a new file name. Desktop checks access again before you save. Each copy stays on your computer even if access changes later. Audio stays in Chronote.

### Listen to a saved recording

Choose **Listen** on a meeting with audio access, or choose the play button beside a speaker to start at that line. The first time, choose **Allow playback** and approve the connection in your browser with the same account. Choose **Play recording** when you return. If you closed the tab, choose **Cancel request** and try again. You can also choose **Listen in browser**.

If you see chapter headings, use the play button beside a heading to listen from that point. Pause from the chapter, the highlighted speaker’s line or the player. **Audio** times start with the recording. Transcript times start with the meeting, so they may differ.

Drag the position slider or change **Playback speed**. You can move between Notes, Transcript and People without interrupting playback. The transcript follows the current voice. Scroll away to read another part, then choose **Back to audio** to return. Choose **Close player** to stop listening. Playback is unavailable while recording so the app's audio stays out of your system track.

### Recover a recording

If the connection drops, keep recording. Desktop saves finished audio segments on your computer and tries to send missing ones when you stop.

1. Reconnect and open **Saved locally**. Sign in to the account you used to record. Use the start time to tell recordings apart. It stays the same when you retry. If you see a message about another account, its recordings stay on this computer until you sign back in.
2. Choose **Retry upload**. If the connection dropped, Chronote may have received more audio than the counter shows. Desktop checks the original upload and sends only missing audio. For older recordings, check the account name and server before choosing **Upload here**. Choose **Cancel** to keep the files and switch accounts.
3. After **Upload received**, open **My meetings** to find the notes. If a local copy remains, **Open folder** shows its files. Delete them only when you no longer need them.

If Desktop closed during recording, it looks for finished audio and the last readable part of each input, even in the first minute. The last moments may be missing. If no audio could be recovered, use **Open folder** to inspect the original files. A paused draft stays on your computer with retry disabled.

If you see **Check recording folder**, Desktop couldn't read enough information to confirm the upload. Choose **Open folder** to inspect the files. Copy any audio you want to keep to another folder. **Folder location** shows the path. Desktop offers no retry or delete action for this folder.

If the list takes too long to load, choose **Refresh saved files**. To remove a recording from this computer, choose **Delete**, check its name and date, then choose **Delete local files**. This permanently removes the whole recording folder. Choose **Keep files** if you’re unsure whether the audio reached Chronote.

### Update Desktop

On builds with in-app updates, Desktop checks once when you open it. Choose **Later** to keep the update in **Settings** until you reopen Desktop. You can do this during a recording. In Compact and smaller windows, the notice hides while you record or upload.

Finish recording and uploading before choosing **Install and restart**. If an update disappears or the connection fails, choose **Settings > Check for updates** to get the current version. For older builds without **Check for updates**, use the current Windows installer.

## Context menu commands

Right-click a user in the voice channel to access:

- **Stop recording**: Ends the current meeting. For short auto-recorded meetings, this can cancel the recording instead of generating notes.
