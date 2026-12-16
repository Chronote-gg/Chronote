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

Chronote tries to send a welcome DM to the installer or server owner. **Open in Discord** takes you to the server you just added. **Open in Chronote** takes you to that server’s meeting library. If the DM can’t reach you, the empty library also shows the recording steps.

After authorization, choose **Open Discord** in the guide. You can start recording without signing in to the web portal.

## Step 2: Record your first meeting

1. Join a voice channel.
2. Run `/startmeeting` in a text channel.
3. When you're done, click **End Meeting** on the **Meeting Started** message. Chronote will post your notes alongside the recording controls.

You can also start from **Apps** -> **Start meeting** on yourself, Chronote, or another person in your voice channel. The slash command accepts optional `context`, `tags` and `notes-channel` values. None is required for your first recording.

Chronote joins the voice channel and waits for a stable Discord voice connection before recording. The full startup attempt can take up to 30 seconds. For both manual and automatic recordings, wait for the recording-start message before speaking. If Discord voice does not become ready in time, Chronote tells you that the recording did not start.

If you need help finding the message, **View recording** in the private reply takes you to it. If the message includes **Open meeting**, you can follow the live transcript in the portal.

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

Open **Open portal** on the website, or follow a private meeting link. If your Chronote session has expired, the portal takes you through Discord and returns to the page you requested. Discord can skip another approval click when you already granted access in that browser. First-time authorization, a revoked grant or a signed-out Discord browser can still require interaction. Adding the bot to a server has its own permission approval.

If signing in would discard unfinished edits or an upload, Chronote warns before leaving the page. **Stay here** keeps that local work in the tab with saving paused. **Continue to sign in** leaves the page and discards that unfinished work. It does not automatically repeat a failed save or purchase.

If Chronote cannot check your session, use **Retry**. A sign-in or connection error does not mean your meetings were deleted. Use **Switch account** when you want an interactive account change.

## Browse your recordings

Open **Meetings** in the portal to browse recordings you can access across servers and personal recordings. It starts with all sources, all time and active meetings. Choose a server or **Personal recordings** in the source list. On mobile, the sources appear above the list, and **Filters** opens the date, archive, tag and channel controls. Personal recordings includes recordings shared with you.

Check **Only meetings I attended** to show conversations you participated in. Creating a recording or receiving a shared recording does not count as attendance. Use **Load more** for older results. **Search loaded meetings** searches the recordings already loaded, and the count describes those loaded results.

Use **Clear filters** to reset your search and filters while keeping the selected source. This action appears when a filter or search is active.

Select a meeting to read its notes and transcript. With a keyboard, press **Tab** to move between meetings, **Enter** to open one and **Escape** to return to its row. Old server Library links and direct meeting links still open the matching destination. Uploads, personal settings, Ask, billing and server settings remain available with their existing permissions.

## Optional setup for server admins

Choose your server in the [first meeting guide](https://chronote.gg/join) or open **Server settings** in the portal. You can record before you change anything.

- **Spoken language** helps Chronote recognize short phrases. Keep **Auto** if you ever switch languages. If you always speak one language, select it by its English or local name.
- **Server context** gives your summaries background. Tell Chronote what your group does and explain shorthand. Only include details that belong in every meeting on the server.
- **Recording settings** lets you pick a default notes channel or turn on automatic recording for a voice channel.

### Meeting memory

If your group returns to the same projects, open **Meeting memory** and choose **Turn on meeting memory**. This replaces the usual excerpts from previous meetings in the voice channel with up to five short topics from the past 30 days. Only meetings that start after you enable it can contribute. Both the voice channel and the notes channel must match.

Chronote looks for a topic in the transcript and the delivered notes. It uses the topic as a clue when writing future notes. Your server context stays separate. A private meeting, an archived meeting or a meeting you’ve deleted won’t supply a topic. A change to the source notes or their access also retires the topic.

In **Server settings**, open **Meeting memory** to review recent topics from meetings you can open. **Clear memory** starts fresh. **Turn off history** stops using both topics and previous meeting excerpts for new recordings. Neither action changes existing notes, recordings or the server context you wrote.

## Check your first meeting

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
