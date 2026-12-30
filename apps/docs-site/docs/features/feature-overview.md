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
| Maximum meeting length            | 90 minutes                  | 4 hours                     | 4 hours                     |
| Meetings eligible for Ask         | Accessible retained history | Accessible retained history | Accessible retained history |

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

Use server context to describe your team and its work. For example, "We maintain the Rocket API for the backend engineering team."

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

If you open a meeting and see **Updating Discord**, Chronote is sending a previous edit. If the original post is missing or Chronote can’t confirm it was posted, check the channel before posting a second copy.

You’ll see **Saved** only after you edit a title, change notes, import notes or approve a correction. Chronote saves your changes before updating the Discord post.

- **Saved. Updating Discord.** Chronote is sending the update. You can leave the meeting or keep reading.
- **Saved. Discord is up to date.** The Discord post matches the latest saved version, including any edits made while the update was in progress.
- **Saved in Chronote only.** Discord updates are paused. For example, Chronote may be unable to verify the original post.
- **Saved. Discord update needs attention.** Check the post and ask a server manager to confirm that Chronote can still update it. Chronote won’t recreate a missing post automatically.

A personal meeting without a Discord destination shows **Saved.** Notion exports have their own status.

If another edit reached Chronote first, refresh and review the current notes before saving again. You only need to approve a correction once.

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
- Asking questions about meetings across servers and personal recordings.
- Uploading personal audio or video files for transcription and notes.
- Configuring personal Notion automation from **Personal Settings** for uploaded and personal meetings.
- Reading full transcripts and notes.
- Sharing meeting links with teammates.
- Suggesting and applying notes corrections.
- Importing Markdown or plain-text notes from another app.
- Managing server settings (context, dictionary, auto-record, Notion automation).
- Archiving or permanently deleting meetings.

**Home** shows up to five recent meetings from the last seven days. Choose **Today** or **30 days** to change the date range. Select **View all meetings** to search the full list, or use **Open in Chronote** on a Discord summary to go straight to a meeting.

Select a server to manage its settings or billing. **Support** in the sidebar opens an email to Chronote support.

### Archiving and deleting meetings

Open a meeting to find **Archive** and **Delete permanently**. Both appear for the owner of a personal meeting and, for a server meeting, for members with **Manage Server** who can read it.

- **Archive** moves the meeting to the **Archived** view and hides it from Ask, share links and Remote MCP. Use **Unarchive** to bring it back.
- **Delete permanently** removes the audio, transcript, chat log, notes, summary and meeting name for everyone, deletes the meeting's posts in Discord where Chronote can, and turns off its share link. Type `DELETE` to confirm. It cannot be undone, and it is not available while the meeting is still recording or processing, while Chronote is updating its Discord posts, or for 15 minutes after an upload is submitted. The menu shows the reason when it is unavailable. If deleting takes too long, Chronote asks you to run it again, and the second run finishes the job.

Deleting keeps a record that a meeting took place, with its time and length, so weekly usage limits stay accurate. Pages already exported to Notion and saved Ask answers are not changed. See the [Privacy Policy](../legal/privacy.md#how-long-we-keep-things) for exactly what is kept.

### Starting a question in Ask

On **Home** or in **Ask**, type a question to search **All meetings**. This includes personal recordings you can access and meetings from servers where you have permission to use Ask. These chats are private.

On **Home**, the answer appears under your question. Ask a follow-up there or select **Open full conversation** (the arrow in a square) to continue in **Ask** with your draft. Starting a **New chat** on Home keeps any draft you were writing in a different Ask conversation.

Type `#` to pick a channel or `@` to pick a person. Use the arrow keys and Enter to choose a suggestion. Press Enter to send or Shift+Enter for a new line.

Select **Stop** or press Escape in the question box to stop an answer, even while it’s starting. Your question stays in the box so you can edit and resend it.

If **Home** can’t check your access to Ask, select **Try again**. Once access is confirmed, the same chat reopens with your draft.

If you reload **Home** during a follow-up, Chronote checks for the answer. If it was interrupted, review the question and send it again to continue in the same chat.

**My chats** shows your conversations across servers, most recent first. On a phone, tap **Chats** to see the list. Search by server name, title or summary. Older chats you archived appear under **Archived**.

Open a chat to continue with its original meeting access and sharing settings. For example, if the chat started in one server, follow-up questions search only that server. Choose **New chat** to ask across all meetings again.

To narrow both the history and new questions, open **All meetings** and choose a server. Switching the filter keeps your draft and clears attached meetings. Choose a server to see chats others have shared there. In Discord, `/ask` stays in the current server.

You can attach up to three meetings to a question. Choose from recent meetings or select **+ Meeting** in **Ask** to search titles, summaries and notes. To swap one out, remove it above the input and choose another. Ask reads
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

Chronote Desktop is a Windows-only beta. Any Chronote account can sign in and upload; no special access is needed.

1. Open Chronote Desktop.
2. Sign in with Chronote. The app opens your browser, which asks you to confirm the connection and lists what the app will be able to do. Approve it and the browser returns you to the desktop app. Chronote cannot tell which program on your computer opened that page, so only approve it if you just started the sign-in yourself.
3. Choose a microphone and system output device, or keep the defaults.
4. Click **Start recording**.
5. Click **Stop and upload** when the meeting ends.

Desktop recordings use your Chronote account and do not require a Discord voice channel. Keep the app open until the upload is received. Processing continues in Chronote after the upload completes. If upload fails, or if the app closes after one or more segments were sealed, Chronote Desktop keeps the local recording available in **Saved recordings** so you can retry the upload, open the local folder, or delete it when you no longer need it. Use **Open Chronote** in the desktop app to open **My Meetings** in the web portal.

On builds that offer in-app updates, Desktop checks after launch. You can also choose **Settings > Check for updates**. Finish recording and uploading before choosing **Install and restart**. For older builds without **Check for updates**, use the current Windows installer.

## Context menu commands

Right-click a user in the voice channel to access:

- **Stop recording**: Ends the current meeting. For short auto-recorded meetings, this can cancel the recording instead of generating notes.
