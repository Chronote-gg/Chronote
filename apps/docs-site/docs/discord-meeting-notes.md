---
title: Discord Meeting Notes
slug: /discord-meeting-notes
description: Record Discord voice calls, create structured meeting notes, and retrieve past decisions with Chronote.
---

Chronote records a Discord voice call, writes the meeting notes, and posts them back to the channel, all without asking anyone to leave Discord. It transcribes each speaker separately and keeps the meeting available for later questions and corrections.

## When Chronote fits

Chronote is useful when important decisions happen in voice and the people involved need more than a raw recording afterward. Common examples include:

- Community planning calls and moderator meetings.
- Project standups, retrospectives, and design reviews.
- Study groups and tutoring sessions.
- Game, event, and campaign planning.
- Any recurring Discord call where decisions or assignments otherwise live only in someone's memory.

One install covers the whole server, and notes land in the channel where the group already talks.

## What happens in a meeting

1. **Start recording.** Join a voice channel and run `/startmeeting`, use the Start meeting app action, or let an administrator configure auto-recording for selected channels.
2. **Keep talking normally.** Chronote records the voice channel, captures meeting-channel chat and attendance, and transcribes each speaker separately.
3. **End the meeting.** Use the End Meeting button, disconnect Chronote, or leave the voice channel. Auto-recorded meetings also end when the channel empties.
4. **Read the result in Discord.** Chronote posts a summary, decisions, open questions, and next steps back to the notes channel.
5. **Find it later.** The web portal stores the meeting record, and `/ask` answers questions about accessible meetings, citing the source meeting and timestamp.

See [Meeting Lifecycle](/core-concepts/meeting-lifecycle/) for the complete recording and processing flow.

## Transcription language

By default Chronote detects the spoken language of each audio snippet, so meetings held in a language other than English are transcribed in that language. Server admins can pin a language in **Server Settings** under **Advanced** -> **Transcription** -> **Transcription language**. Pinning is recommended for servers that mostly speak one language other than English, because very short utterances are otherwise occasionally detected as the wrong language. Each meeting keeps the language it had when it started, so a change applies to new meetings.

## Automatic speech detection {#experimental-speech-detection}

Chronote automatically checks Discord audio snippets for speech. It can skip transcription for a whole snippet when it detects only silence or background noise. The recording still includes that audio.

If the check is uncertain or fails, Chronote sends the snippet for transcription. Very quiet or brief speech can still be missed.

## Updates and interrupted recordings

Routine Chronote updates normally do not stop meetings from starting. A recording that is already running continues until it ends, and new meetings can usually start while an update is in progress. A brief service interruption can still delay a start; try again after a few minutes. The usual server limits and one-recording-per-server rule still apply.

If a recording is interrupted, Chronote finishes it automatically from the conversation saved so far, using the original transcription and notes settings. Partial notes are marked **Interrupted**, show when the recording ended where that time is known, and keep their coverage warning. Chronote does not rejoin the voice channel.

See [Interrupted recordings](/core-concepts/meeting-lifecycle/#interrupted-recordings) for the statuses and saved-coverage limits.

## Review the transcript and recording

Open the saved meeting in **Meetings**. Use **Filters** in the transcript to show just voice, chat, spoken chat, joins and leaves, or Chronote events. Select **Show all** to clear the filters. On a recorded voice line, select **Play from here** to jump to that point in the audio. While a line is playing, select **Pause** on that line to stop playback. Supported chat images appear inline for signed-in meeting viewers when the attachment is still available. On public share pages, open the attachment link to view the file.

Open a saved meeting to read the **Summary** first. On desktop, choose **Open fullscreen** to read the transcript alongside the notes. On a phone, tap **Transcript**.

Under **Audio**, expand **Chapters** to jump between topics. Chapters appear when a recording has reliable timing and clear topic changes. If the transcript shows voice entries, select a chapter title to scroll to its heading without moving the playhead. If you filter out voice entries or use the compact desktop drawer, selecting a title moves the playhead to that chapter. Use **Play** to start from a chapter or **Pause** to pause the shared player.

## Changing saved notes

Edit or import notes, approve a correction, or rename a meeting using the usual permissions. Chronote saves the meeting record and updates its existing Discord posts automatically. The portal distinguishes saved changes, a pending Discord update, verified delivery, and updates needing attention or held publication. Your saved notes remain available while Discord catches up.

See [Saved notes and Discord updates](/features/#saved-notes-and-discord-updates) for status meanings and limits. Notion export is separate. If automatic exports pause or need attention, server managers can select the server in **Meetings** and choose **Review settings**.

## More than transcription

A transcript preserves what was said; useful meeting notes make that conversation easier to act on. Chronote can:

- Highlight decisions, unresolved questions, and next steps.
- Assign action items using valid Discord member or role mentions.
- Use server context and a managed dictionary for project names and specialized terms.
- Include text chat and attendance alongside the spoken conversation.
- Let attendees suggest corrections, with an authorized person approving the change.
- Provide audio and transcript downloads from the portal, and export current notes to Notion.
- Auto-record only the channels an administrator chooses.

The [Features reference](/features/) lists the current commands, permissions, and output for each capability.

## Recording visibility and access

Chronote only records while a meeting is running. It appears in the voice channel and posts a meeting status message so participants can see that recording is active. Administrators decide whether to enable auto-recording and can independently control viewer access to stored transcripts and audio.

Meeting content is not part of Chronote's public website. Access through Discord, the portal, shared links, and Remote MCP follows the documented permission rules. Read the [Privacy Policy](/legal/privacy/) for the data collected during a meeting, storage, service providers, and deletion requests.

## Try a first meeting

Chronote has a free server plan. To test the workflow:

1. [Add Chronote to your Discord server](https://chronote.gg/).
2. Complete the short [Getting Started](/getting-started/) setup.
3. Run one real voice meeting and review the notes with the participants.

That first completed meeting is the best test: it shows whether the transcript recognizes your terminology, whether the note structure fits the group, and which context or dictionary entries would improve the next result.
