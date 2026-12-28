---
title: Getting Started
slug: /getting-started
---

This guide walks you through adding Chronote to your Discord server and running your first recorded meeting.

## Try the guided demo

If you see a demo voice channel linked in **About Chronote** on Discord, joining it starts recording automatically. Use a made-up topic since others with access to the demo output channel can see your notes.

Chronote tags the person who started the demo when recording starts. Select **End Recording** on that post or leave the voice channel when you're done. Chronote posts the finished notes in the demo output channel and tags the same person again.

## Prerequisites

- A Discord server where you have **Manage Server** permission.
- At least one voice channel and one text channel.
- Chronote added to the server. The Free plan can record your first meeting.

## Step 1: Add Chronote to your server

Use the invite link from [chronote.gg](https://chronote.gg) to add the bot. Discord will prompt you to select a server and confirm permissions. Chronote needs:

- **View Channels**, **Send Messages**, **Read Message History**, and **Embed Links** in text channels where it will post notes.
- **Connect** and **Speak** in voice channels it will record.

After the bot joins, it sends the installer (or server owner) a DM with the recording steps. **Open portal** opens Meetings with that server selected, and the server-named button opens Discord. If the DM is blocked, the empty server source has the same instructions.

After authorization, the first-recording guide offers **Open Discord** and an example of the notes. Use the server where you added Chronote. You do not need to sign into the web portal to start a recording.

## Step 2: Record your first meeting

1. Join a voice channel.
2. Run `/startmeeting` in a text channel.
3. Follow Chronote's private link to your recording, then press **End meeting** when you're done.

You can also start from **Apps** -> **Start meeting** on yourself, Chronote, or another person in your voice channel. The slash command accepts optional `context`, `tags` and `notes-channel` values. None is required for your first recording.

Chronote joins the voice channel and waits for a stable Discord voice connection before recording. The full startup attempt can take up to 30 seconds. For both manual and automatic recordings, wait for the recording-start message before speaking. If Discord voice does not become ready in time, Chronote tells you that the recording did not start.

The private **View recording** link opens the published recording message with its **End Meeting** button, including when it is in the same channel where you ran the command.

Controls and notes go to your one-meeting choice, then the voice-channel override, then the server default. If none is configured, they go to the text channel where you ran the command. A deleted or inaccessible destination blocks the start without fallback. Changing a default during recording affects the next meeting.

## Find your notes

End the meeting in any of these ways:

- Click the **End Meeting** button on the embed.
- Right-click Chronote in the voice channel and select **Disconnect**.
- Leave the voice channel (the meeting ends when no participants remain).

Chronote processes the recording:

1. Audio is transcribed per speaker.
2. Notes are generated from the transcript, context, and dictionary.
3. A summary embed and full notes are posted to the same destination as the recording controls.
4. Everything is saved to your meeting history.

## Sign in to the portal

Select **Open portal** on the website or follow a private meeting link. If you're already signed in, visiting [Chronote](https://chronote.gg/) opens your portal. You can still [try the sample meetings](https://chronote.gg/#home). The examples use fictional meetings and answer questions locally in your browser.

[Compare recording limits](https://chronote.gg/#plans) or [see monthly and annual prices](https://chronote.gg/upgrade) before signing in. One subscription covers the whole server. When you choose a server, Chronote checks which offers it qualifies for before you pay.

If your session has expired, the portal takes you through Discord and returns to the page you requested. Discord can skip another approval click when you already granted access in that browser. First-time authorization, a revoked grant or a signed-out Discord browser can still require interaction. Adding the bot to a server has its own permission approval.

If signing in would discard unfinished edits or an upload, Chronote warns before leaving the page. **Stay here** keeps that local work in the tab with saving paused. **Continue to sign in** leaves the page and discards that unfinished work. It does not automatically repeat a failed save or purchase.

If Chronote cannot check your session, use **Retry**. A sign-in or connection error does not mean your meetings were deleted. Use **Switch account** when you want an interactive account change.

## Find a meeting or ask a question

**Home** shows up to five recent meetings you can open across your servers and personal recordings. It starts with **7 days**. Choose **Today** or **30 days** to change the window. Open a meeting to read the notes, or select **View all** for the full list.

Ask a question on **Home** or open **Ask** in the sidebar. **All meetings** includes personal recordings you can access and meetings from servers where you can use Ask. Open **All meetings** to narrow the question to one server. The date range above the question box only changes the recent meetings list.

Type `#` for a channel or `@` for a person from recent meetings. Use the arrow keys and **Enter** to add the name to your question without notifying anyone.

Open **Meetings** in the portal to browse recordings you can access across servers and personal recordings. It starts with all sources, all time and active meetings. Choose a server or **Personal recordings** in the source list. On mobile, the sources appear above the list, and **Filters** opens the date, archive, tag and channel controls. Personal recordings includes recordings shared with you.

Check **Only meetings I attended** to show conversations you participated in. Creating a recording or receiving a shared recording does not count as attendance. Use **Load more** for older results. **Search loaded meetings** searches the recordings already loaded, and the count describes those loaded results.

Use **Clear filters** to reset your search and filters while keeping the selected source. This action appears when a filter or search is active.

Select a meeting to read its notes and transcript. With a keyboard, press **Tab** to move between meetings, **Enter** to open one and **Escape** to return to its row. Old server Library links and direct meeting links still open the matching destination. Uploads, personal settings, Ask, billing and server settings remain available with their existing permissions.

## What to set up next

Before recording, check who can see posts in your Discord notes channel. The owner, Administrators and members with **Manage Server** can review **Server access** on the first-meeting guide or in **Server Settings**. By default, the owner, Administrators and recorded attendees, including voice channel chat participants, can read saved server meetings. [Review the access rules](../admin/setup-and-access.md#web-portal-access).

Optional setup can wait until after your first recording. Expand **Optional setup** on the guide for `/context` and `/autorecord`, or use Server Settings to choose a default notes channel. Existing command and settings permissions still apply. `/onboard` has been retired; old wizard controls link to the portal without changing settings.

Use **Open meeting** on the Discord notes or the website guide to open that saved meeting. **Open portal** opens Meetings with that server selected before or after recording. The portal asks you to sign in with Discord if needed and returns to the intended destination.

The guide distinguishes recording, preparing notes and saved notes. A partial or failed Discord delivery still offers the saved meeting, with a notice to check Chronote's notes-channel permissions. Interrupted recordings keep their coverage warnings.

| Task                         | Command                              | Details                                 |
| ---------------------------- | ------------------------------------ | --------------------------------------- |
| Teach names and domain terms | Server Settings or `/dictionary add` | [Features](/features/)                  |
| Set server/channel context   | `/context set-server`                | [Admin Guide](/admin/setup-and-access/) |
| Enable auto-recording        | `/autorecord enable`                 | [Admin Guide](/admin/setup-and-access/) |
| Explore the web portal       | Link in meeting summary              | Browse past meetings and share notes    |

## Permissions summary

| Permission           | Where          | Why                                                   |
| -------------------- | -------------- | ----------------------------------------------------- |
| View Channel         | Text channels  | Access notes channels                                 |
| Send Messages        | Text channels  | Post meeting embeds and notes                         |
| Read Message History | Text channels  | Update meeting status and summary messages            |
| Embed Links          | Text channels  | Post meeting status, notes, and summary embeds        |
| Connect              | Voice channels | Join and record audio                                 |
| Speak                | Voice channels | Required by Discord for voice bots                    |
| Manage Channels      | Server-wide    | Required for `/autorecord`, `/context`, `/dictionary` |
