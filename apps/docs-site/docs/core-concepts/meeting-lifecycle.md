---
title: Meeting Lifecycle
slug: /core-concepts/meeting-lifecycle
---

Every Chronote recording follows a predictable lifecycle. Understanding these stages helps you get better notes and troubleshoot issues when they arise.

## Stage 1: Start

A meeting starts in three ways:

- **Manual**: A user runs `/startmeeting` while in a voice channel, or right-clicks themselves, Chronote, or someone in their voice channel and selects **Apps** -> **Start meeting**. The slash command can optionally include a `context` description and `tags`.
- **Auto-record**: A user joins a voice channel that has auto-recording enabled. Chronote starts recording automatically and posts an "Auto-Recording Started" embed.
- **TTS-only**: A user runs `/say`, or joins a channel with automatic chat-to-speech enabled. Chronote joins only to play TTS and does not create a recorded meeting.
- **Personal upload**: A user uploads an existing audio or video file from the web portal. Chronote creates a personal meeting owned by that user.

At this point, Chronote joins the voice channel and begins capturing audio from each participant separately. A recording message appears in the resolved notes channel with controls. For manual starts, the destination order is an optional `notes-channel` choice, the voice-channel override, the server default, then the invocation text channel only when nothing is configured. Context-menu starts use the saved defaults too. Auto-recording requires a configured destination and has no invocation-channel fallback.

The `/startmeeting` response is private, even when the recording is posted in the same channel. After Chronote publishes the recording message, **View recording** opens that exact message. The one-meeting choice accepts ordinary server text channels and does not change saved settings or grant channel access.

An unavailable or inaccessible configured destination blocks the start without fallback. Chronote fixes the destination when recording starts: its controls, processing updates and final notes stay there even if an administrator changes settings during capture.

**Constraints**: Only one meeting can record per server at a time. A meeting whose recording has stopped does not count, so the next meeting can start while the previous notes are still processing. The user who starts the meeting must be in a voice channel. The server must have available meeting minutes on its plan.

## Stage 2: Capture

While a recorded meeting is active, Chronote captures three streams of data:

- **Voice audio** from each participant as individual audio snippets. Audio is processed through a noise gate that filters silence and very quiet segments.
- **Chat messages** from the text channel, including any images shared (which are later captioned by AI).
- **Attendance** tracking who joins and leaves the voice channel.

During capture, the meeting embed stays pinned with buttons for **End Meeting**, **Edit Tags**, and a link to the **Live Transcript** on the web portal (if configured).

TTS-only sessions skip capture entirely. Chronote does not subscribe to user voice, record bot audio, transcribe speech, store chat logs, generate notes, or upload meeting artifacts. The bot leaves when the voice channel empties, after a period without spoken TTS activity, or when an authorized user runs `/tts stop` or `/leave`.

## Stage 3: Process

Processing begins when the meeting ends. The embed updates to show "processing" status. This stage involves several steps:

1. **Transcription**: Each audio snippet is sent to OpenAI's transcription model, which detects the spoken language unless the server pins one. Snippets recognized as speech also carry up to 20 of your dictionary terms as recognition hints, so names and jargon are spelled correctly in the transcript. Quality checks filter out noise, silence, low-confidence text from quiet audio, and output that only lists dictionary terms.
2. **Transcript cleanup**: A language model pass cleans up the raw transcription for readability.
3. **Notes generation**: The full transcript, chat log, participant roster, server/channel/meeting context, dictionary entries (with definitions), and recent meeting history are sent to a language model that produces structured meeting notes.
4. **Artifact upload**: The audio recording, transcript, and chat log are uploaded to cloud storage.

The processing step typically takes 1-3 minutes depending on meeting length.

## Stage 4: Publish

Chronote posts the available results to Discord once the notes are ready. The full audio recording may still be processing when the notes appear. Open the meeting in the library to find the recording when it is ready.

- A **Meeting Summary** embed with: meeting name, one-sentence summary, start/end times, duration, attendees, voice channel, and tags.
- One or more **Meeting Notes** embeds containing the full generated notes (paginated if long).
- Action buttons: **Open in Chronote** (web portal link), **Helpful** / **Needs work** (feedback), **Suggest correction**, **Rename meeting**, **Edit Tags**.

The meeting is also saved to your meeting history in the database, accessible through the web portal and the `/ask` command.

A completed meeting means that processing ended. It does not guarantee that Chronote generated notes or produced a complete transcript. If a Discord or personal recording contains no usable speech, Chronote finishes without generating notes and explains why. If some audio could not be transcribed but usable text remains, Chronote generates notes from that text and warns that the notes may be incomplete. For Discord recordings, Chronote omits the partial-transcript warning for brief audio gaps when the total missing audio can be bounded to two seconds or less. Other recording or transcription problems can still cause a warning. A processing failure remains separate from both outcomes.

If Notion automation is enabled, Chronote exports completed meeting notes after they are saved. Server automation uses the server manager's configured destination. Personal automation uses the personal meeting owner's Notion destination.

## Interrupted recordings

Chronote saves audio in short pieces while it records. If the Chronote process recording a meeting stops unexpectedly, for example during a restart, Chronote finishes the meeting automatically from the audio saved before the interruption. It does not join the voice channel again. Processing follows the meeting's original transcription and notes settings. It does not generate notes when notes were disabled, and it does not invent notes when no usable saved speech remains. A meeting with no saved audio at all ends as failed without a notice.

If Chronote tells you it stopped because it could not safely save audio, the last part of the conversation may be missing. Start a new recording before continuing the discussion. Check where the saved recording ends before relying on the notes.

Partial notes from an interrupted recording keep an **Interrupted** status and say that the recording was interrupted. They show when it ended where Chronote knows that time, and say so when it does not. A warning explains that they cover only the saved recording. The warning remains after notes edits and corrections, and appears in Discord, the library, shared meetings, copied or downloaded notes, Remote MCP, and Notion exports. Known transcription gaps still carry a warning even when recording itself finished.

The server can start a new meeting within about a minute of the interruption. It does not wait for the interrupted meeting to finish processing.

If processing keeps failing, Chronote retries a few times with growing pauses, then marks the meeting as failed, posts one notice and keeps the saved audio. If only the one-sentence summary cannot be generated, the meeting still completes: its notes and transcript are saved and posted, and the summary card shows "Summary unavailable." If Discord rejects the notes post temporarily, Chronote keeps retrying for up to a day while the meeting and its notes stay available in the portal. If Chronote has lost access to the channel, it stops trying. In rare cases a meeting interrupted while its notes were being posted can show part of its notes twice.

Once the summary and notes are posted, later notes edits and meeting renames update those same Discord posts. Existing links to the meeting and interruption warnings stay in place.

If the live page cannot confirm the recording status, it shows **Status unavailable** instead of Complete. Use **Retry** to check again, or open the meeting library for saved content and recovery status.

## Stage 5: Revise

After publishing, authorized users can refine the notes:

1. Click **Suggest correction** on the meeting summary.
2. Describe what should change in the modal (up to 1500 characters).
3. Chronote generates a minimal correction using the transcript as ground truth and shows a line diff.
4. An authorized user (meeting creator, or anyone with Manage Channels for auto-recorded meetings) reviews and clicks **Accept & update** or **Reject**.

Accepted corrections update the notes in place, increment the version number, and record the edit in the suggestion history. Each correction builds on the previous version, so the AI has full context of past edits.

## Auto-record cancellation

If an auto-recorded meeting produces too little content (e.g., someone briefly joins then leaves), Chronote cancels the meeting instead of generating notes. The start embed is replaced with an "Auto-Recording Cancelled" message showing the reason.

## Meeting duration limit

Free servers can record up to 90 minutes per meeting. Basic and Pro servers
can record up to 2 hours. Selected Basic and Pro servers in the four-hour
pilot can record up to 4 hours per meeting. When a meeting reaches its limit,
Chronote ends the recording and starts processing it.

## Weekly minutes limit

Free and Basic have rolling seven-day recording allowances. If a server reaches
its allowance, new meetings can start once enough older recording time falls
outside that window. Chronote posts a warning when the server approaches or
reaches its allowance. Basic's 20-hour allowance also applies during the pilot.

## Context and quality factors

Several factors influence the quality of transcription and notes:

| Factor           | How to configure                | Effect                                                 |
| ---------------- | ------------------------------- | ------------------------------------------------------ |
| Server context   | `/context set-server`           | Helps the AI understand your team, project, and domain |
| Channel context  | `/context set-channel`          | Adds channel-specific context (e.g., "design reviews") |
| Meeting context  | `/startmeeting context:` option | Describes this specific meeting's topic                |
| Dictionary terms | `/dictionary add`               | Corrects spelling of names, acronyms, jargon           |
| Audio quality    | Participant microphone settings | Clearer audio produces more accurate transcription     |
| Speaking volume  | Participant microphone levels   | Very quiet audio may be filtered by the noise gate     |
