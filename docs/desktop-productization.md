# Chronote Desktop Productization

Status: beta productization in progress.

Tracking issue: [#249](https://github.com/Chronote-gg/Chronote/issues/249)

## Current Release Posture

- Windows is the first supported desktop target.
- Desktop API access is open to any signed-in account, gated by desktop OAuth token scopes.
- Production desktop builds must not include OpenAI credentials.
- Updater-enabled beta artifacts require Tauri signatures. Windows publisher signing is optional for beta.
- Stable releases are blocked until Authenticode signing is configured and verified.
- Updater-enabled Windows installers check their configured feed. Packages built without the updater option have no feed. Staging a signed build and promoting its manifest are separate steps.

## Desktop Studio

See the [meeting reads decision](adr-20261214-desktop-meeting-reads.md) for the proposed API and recovery boundaries.

**Cancel sign-in** ends the current browser request. The user can retry immediately if they closed the tab. **Cancel request** or closing the edit or playback dialog also ends the pending approval and leaves existing access intact. Each request has its own ID. A late cancel cannot stop a newer request.

The Windows recorder owns capture and segmented upload. Desktop checks native status before offering Record. The signed-in name can appear before that check completes. If Windows doesn't answer within ten seconds, **Check recorder** repeats the check without starting a recording.

Studio is the normal two-pane view. Focus increases reading space. Compact saves the window geometry for the current session, allows pinning and restores the prior geometry when closed. All layouts keep Stop and upload available while reading another meeting. **Stopping recording** lasts until the native recorder confirms that both audio inputs stopped. Desktop then shows **Uploading recording** without the live timer or meters. **Upload received** requires a server receipt.

During capture, **Details** lets the user save a title and tags to the local manifest. The recorder checks the recording start time before writing. Only saved changes survive a window reload. Stop and retry use that same manifest. They never overwrite the fields with a value from the window.

```mermaid
flowchart TD
    A[Open Desktop] -->|Signed out| B[Approve in browser]
    B -->|Closed the tab| P[Cancel sign-in in Desktop]
    P -->|Try again| B
    B -->|Connect| C[Check recorder]
    A -->|Signed in| C
    C -->|Ready| D[Record]
    C -->|Already recording| E[Recording]
    D --> E
    E -->|Optional| F[Details]
    F -->|Save or revert| E
    E --> G[Stop and upload]
    C -->|Interrupted recording| H[Saved locally]
    G -->|Upload failed| H
    H -->|Details unavailable| L[Check recording folder]
    L -->|Open folder| M[Inspect local files]
    H -->|Different account| N[Sign in to original account]
    N --> H
    H -->|Older recording| O[Confirm upload account]
    O -->|Cancel| H
    O -->|Upload here| I[Prepare notes]
    H -->|Retry upload| I
    G -->|Received| I
    I --> J[View notes]
    K[My meetings] --> J
```

Native close requests are held while a recording or final upload is active. During final submission a reloaded window reconnects to the native upload. Recovery and deletion wait for that work to finish. After an unexpected process exit the recorder checks each source for completed segments and a readable WAV checkpoint. It copies only the samples the writer committed before the exit. A damaged part stays on disk even if the rest of the meeting uploads. The counter shows the segments whose upload Desktop has confirmed. A response can be lost after the server accepts a segment. Retry checks unconfirmed segments against the original upload ID and transfers a file only if the server still needs it. A submitted recording that still has local files offers cleanup and cannot be sent again.

New recordings carry a local marker for the original account and API service. Desktop checks it before repairing, listing, opening, deleting or resending a recording. A different account sees only a notice in **Saved locally**. Older recordings without a marker require confirmation of the account name and service on each retry. Signing out leaves local audio in place. The marker prevents accidental transfers between accounts in Desktop. Anyone with access to the Windows files can still read them.

When a local recording's details are missing, unreadable or incompatible, Desktop shows **Check recording folder** with the folder's modification time when available. The user can inspect the files. Desktop disables retry and deletion for that folder. Empty folders, unrelated directory names and the current capture stay out of the list. A ten-second timeout offers a new scan and ignores late results. Before removing a known recording, Desktop asks the user to confirm the name and warns when the files may be the only copy.

The native client sends read requests to `POST /api/desktop/meetings` with a Desktop bearer scoped to `meetings:read`. The server derives the user from the token, uses the shared meeting browse and access services, checks artifact access again before reading a transcript, and returns no storage URLs. Server administration and direct edits to Discord meeting details remain in the portal. The existing portal link remains available on a server without the Desktop library route. Saved transcript timestamps link to the matching portal event. Ctrl+K searches loaded meetings and accepts pasted links from the configured portal origin. It never reads the clipboard automatically. The reader rechecks access before opening a meeting or locating a transcript line. A live link matches both the server ID and the call ID. If the call isn't loaded, Enter or **Find in Desktop** requests one page of recent accessible meetings on that server, including archived ones. This lookup leaves the library filters untouched and ignores the reply if the user changes the link or closes the picker. The portal link remains available if the call isn't on that page. Neither a timestamp nor a whole meeting link grants public access. In People, the owner of a personal meeting sees the number of people and servers on its sharing list. Meeting recipients see no counts. The meeting reader omits grant records for both. Refresh the meeting to check for changes.

Discord live text uses the existing authorized live meeting owner command. A failed live read clears the transcript and its search and filter controls. Desktop rechecks meeting details when the service reports that the call or meeting is unavailable. The retry message distinguishes this from a failed connection or a request limit. It also refreshes meeting details every 30 seconds for up to two hours. Processing gets a separate 15 minutes of checks. A manual refresh starts a new check after a timeout. The speaker list uses the authorized transcript and keeps voice labels separate from attendees. Deepgram speaker separation, when enabled, runs during processing after upload.

### Finding notes

The meeting reader and Markdown renderer ship with Desktop and load when needed. If either local file cannot load, the recorder stays available. Finish any recording and upload before restarting the app.

Ctrl+K filters recent and loaded meetings locally. Ctrl+F searches the displayed notes or transcript. In split view, focus determines which pane receives the shortcut.

Only offer **Search notes** when the server advertises a configured meeting index. Each submitted search uses `meetings:read`, the existing retained meeting search service and the signed-in account’s current workspaces. The user chooses the workspace and whether to include archived meetings. Search covers all dates. The server caps input at 256 characters, pages at eight results and the wait at 20 seconds. The per-process limit is eight searches a minute per account, including requests for another page. Results indicate partial coverage or keyword-only matching. The reader fetches the current meeting before highlighting matching text. A server that supports browsing without search can still supply the list for local filtering.

### Ask, sharing and corrections

Studio offers these actions when the meeting API advertises `actionsAvailable`. On a server without it, use the portal links. The older `askLinkAvailable` route opens the portal with `contextMeetingId` for an eligible Discord meeting. A browser link alone can never attach context to an existing chat.

#### How do I act on a finished meeting?

```mermaid
flowchart TD
    A[Open meeting] --> B{Choose action}
    B -->|Ask on Discord| C[Check attached meetings]
    B -->|Share| D[Review recipients or audience]
    B -->|Correct notes| E[Generate and review proposal]
    C --> F[Send question]
    F --> G[Open source or return to chat]
    D --> H[Confirm change]
    E --> H
    H --> I{Result confirmed?}
    I -->|Yes| J[Check audience or notes]
    I -->|No| K[Reload before retrying]
```

First use requests the relevant permission through the existing browser approval. The new grant must include the existing grants and match the current account and endpoint. Approval returns to the same action without issuing a write. Each endpoint below requires `meetings:read` as well as the listed access.

| Endpoint under `/api/desktop/` | Additional access               | What to verify                                                                                                                                                                                         |
| ------------------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ask`                          | `ask:write`                     | Start a private chat, select up to three completed Discord meetings, follow a citation and stop a reply during capture. Check history, message links, ratings, owner-only exports and archive.         |
| `chats`                        | `ask:write`, `ask_shares:write` | Check the separate Ask sharing policy. Confirm the audience and test revocation. Shared chats are read-only in Desktop. A chat link uses the conversation ID and can work again after sharing resumes. |
| `sharing`                      | `meeting_shares:write`          | Review an owner’s recipient changes, or create, replace and revoke a server meeting link. Public links require acknowledgement. A meeting link replacement invalidates the old link.                   |
| `corrections`                  | `notes_corrections:write`       | Compare the proposal with saved notes and apply it once. A missing receipt, expired proposal or concurrent edit requires checking current notes. Check the Discord delivery status separately.         |

Copying a message link never changes the audience. Check that another member can read a shared chat but cannot rate its answers or export the owner's thread. Save both formats on Windows and confirm that neither includes an unsent question. Reject existing file names and access changes before export.

Review a long proposal at 720 × 560. Open **Current notes** with the keyboard and scroll to the end of **Proposed notes**. Check that **Revise request**, **Apply correction** and the Discord delivery notice stay visible. Revise the request and confirm that focus returns to the original instructions without saving.

For a local check use synthetic meetings, generated audio and simulated providers. `test/api/desktopViewers.test.ts` checks what another account or a signed-out visitor can see through the portal after Desktop changes a meeting, chat or link. `test/e2e/desktop.actions.visual.spec.ts` exercises the desktop controls with a simulated native bridge.

Before release, repeat the flow on an approved Sandbox build with test accounts. Verify service access, meeting and chat links as a second viewer, the live Ask response and citations, and any Discord delivery separately. A local run establishes none of those hosted outcomes.

### Live personal captions

**Show captions** asks for a choice during each recording. Two background workers run the installed Microsoft English (US) desktop speech recognizer on short memory streams. They receive copies of the mic and system samples from the WAV writer, without opening another audio device. Each input queue holds two seconds of sound. At capacity, the preview skips blocks and reports a gap. The recorder never waits for recognition.

The native client holds up to 180 recent lines in memory for a window reload. The renderer can read new lines for the active start time only. Turning captions off or ending capture clears the draft. The recording upload and final transcript use the existing processing path. The browser preview uses synthetic captions. A Windows debug build with both `synthetic-audio` and `test-hooks` can exercise the actual recognizer using generated WAVs in a temporary test directory.

### Editing a personal meeting

After capture, an owner can rename, archive or restore an unpublished personal meeting and edit its notes and tags. **Allow changes** requests `personal_meetings:write` for the same signed-in account. The app keeps the current grants. Neither edit nor audio access is included in ordinary sign-in.

`POST /api/desktop/meetings/edit` requires both `meetings:read` and `personal_meetings:write`. It checks the personal namespace, owner, publication and meeting state. The client sends the revision it displayed. Content writes go through the shared conditional update service, including the normal manual notes history and any configured Notion sync. Archiving uses the existing access and publication checks. Tag changes use the existing tag service. The write checks the access version and the exact list the editor displayed. Clearing the field saves an empty list. Desktop updates the meeting and checks the active filters after a successful save or refresh. A lost response leaves the draft in the editor and asks the owner to refresh. Do not retry an append automatically.

**Open file** reads one user-selected UTF-8 Markdown or plain text file in the editor. The original file stays on the computer. Both the selected file and the resulting Markdown must fit the 30,000 byte limit. A source name or HTTP(S) URL is optional. Desktop and the portal share validation for these fields. The saved revision keeps them, and an append also shows them in the notes.

### Listening to a saved meeting

Ordinary sign-in keeps the recorder's original scopes. Choosing **Allow playback** asks the browser to approve the existing scopes and `audio:read` for the same account. `POST /api/desktop/audio` requires both `meetings:read` and `audio:read`, verifies current meeting and artifact permissions, then returns a grant to the native client. The renderer only receives an opaque ID and the recording offset. The separate media protocol accepts one bounded range at a time, never forwards the Desktop token to storage and rejects redirects. The next range after 90 seconds requires a fresh grant. The player closes when you leave the meeting or reload the window and stays unavailable during capture.

The website and Desktop group chapters by the first recorded speech in each transcript row. Desktop shows the recording clock for a chapter and the meeting clock for a line. When testing a delayed start, check that the chapter jumps to its speaker even if an earlier speaker resumes at the same instant. Selecting a chapter moves focus without playing audio. A chapter's play button and the active line share one player. A chat-only filter hides chapter headings.

### Saving a copy

Finished meetings offer Markdown notes, plain text transcripts and a JSON copy of meeting details. The client fetches the current details again and requests the transcript only for a transcript export or an explicit selection in JSON. Each read enforces the existing policy. A transcript export includes the entire available timeline. **Copy matches** remains the way to copy a filtered view. No export attaches the audio or a signed storage link.

Windows chooses the destination through a native dialog. The renderer receives no file path. The client checks the active account before and after the dialog and saves a new file without replacing existing files. A saved copy is outside Chronote access controls.

### Importing a file

The native picker keeps the selected file open. The renderer receives a display name, size and opaque selection ID. Only **Upload and process** starts the transfer. The server requires `personal_uploads:write` at `POST /api/desktop/media` and shares personal upload schemas, limits and processing with the portal. The client streams the file, keeps the original in place and checks the existing job if submission confirmation is lost. In-memory selection and confirmation state can survive a window reload but ends when the process closes or the account changes. Check My meetings before submitting again after a restart.

## CI/CD Surfaces

### PR and Master Desktop Package Gate

`.github/workflows/desktop-package.yml` runs only when desktop/release files change, or when manually dispatched.

It has two Windows jobs:

- `Build Windows Desktop Artifacts`: builds unsigned Tauri Windows bundles, validates artifacts, writes `SHA256SUMS.txt`, and uploads workflow artifacts.
- `Native Desktop Smoke`: builds a test-flavored desktop binary and launches it through `tauri-driver` against a mock local Chronote API.

The native smoke test uses a temporary recording directory. It checks Compact resizing and pinning, saving a title and tags during capture, reloading the window and checking the submitted details, native close requests during capture and upload, both synthetic source uploads, a dropped submission and successful retry, the meeting link, and the in-app notes and transcript against local fixtures. Installer install/uninstall validation remains in the manual hardware smoke checklist.

The smoke build uses two Rust features that must not be enabled for production releases:

- `synthetic-audio`: returns deterministic fake mic/output devices, writes valid WAV files, and emits signal events without hardware.
- `test-hooks`: isolates the smoke session in memory. The normal smoke test supplies a synthetic session. For local sign-in testing, the harness opens a loopback consent page in an isolated browser when it receives `desktop-test-open-browser`. Production builds use the default browser and the Windows credential store.

### Windows updater pilot

Desktop checks once per launch on builds with an update feed. Choosing **Later** moves the offer to Settings for the rest of the session, including across sign-in. On a small window or in Compact, the banner stays out of the way during recording and upload. A failed check or installation removes the old offer. Verify that the error remains visible and that a successful recheck is required before another installation attempt.

Build two versions with the same isolated pilot identifier and installer format. Supply a Tauri config overlay with the pilot public key, test feed endpoint and `bundle.createUpdaterArtifacts` enabled. Set the test signing key for the two builds through `TAURI_SIGNING_PRIVATE_KEY`. Use the test feed only for this pilot.

Install the first version, then expose the second version and its detached signature through the pilot feed. Verify that **Install and restart** is unavailable during capture, final upload and a saved-recording retry. Check that a modified download or withdrawn offer leaves the current version running. Then verify an in-place upgrade and relaunch with the saved recordings intact.

The installer terminates Desktop during handoff. The Rust update reservation blocks new recording and upload work through that handoff, and the single-instance plugin prevents a second app window from bypassing the reservation.

### Manual Desktop Release

`.github/workflows/desktop-release.yml` is manually dispatched with a tag such as `desktop-v0.1.0-beta.1`.

It creates a draft GitHub Release and uploads Windows artifacts plus `SHA256SUMS.txt`.

By default the workflow stages a prerelease without Windows publisher signing. Set `DESKTOP_SIGNING_ENABLED=true` in the protected `desktop-release` GitHub environment once Azure Artifact Signing and signature verification are ready. Stable builds require this setting.

Required `desktop-release` environment variables for signed builds:

- `AZURE_CLIENT_ID`
- `AZURE_TENANT_ID`
- `AZURE_SUBSCRIPTION_ID`
- `AZURE_ARTIFACT_SIGNING_ENDPOINT`
- `AZURE_ARTIFACT_SIGNING_ACCOUNT_NAME`
- `AZURE_ARTIFACT_SIGNING_CERTIFICATE_PROFILE_NAME`
- `DESKTOP_SIGNING_ENABLED=true`

The signed path uses GitHub OIDC through `azure/login`, signs built `.exe` and `.msi` files with `azure/artifact-signing-action`, and verifies Authenticode signatures before validating checksums or uploading release assets. Keep `DESKTOP_SIGNING_ENABLED=false` for unsigned beta drafts.

### Stage an updater release

Protect the `desktop-release` environment with a master-only deployment rule and a release reviewer before storing a production signing key. Add these environment settings.

- Variable `DESKTOP_BETA_UPDATER_ENDPOINT` with the public HTTPS beta manifest URL. Use a dedicated feed so a repository-wide latest release or a stable build cannot change what beta clients see.
- Variable `DESKTOP_UPDATER_ENDPOINT` with a separate stable HTTPS manifest URL when stable rollout is ready.
- Variable `DESKTOP_UPDATER_PUBLIC_KEY` with the Tauri public key contents.
- Secret `TAURI_SIGNING_PRIVATE_KEY` with the matching private key and, for a password-protected key, secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Keep a separate encrypted recovery copy.

Dispatch **Desktop Release** from master with `updater` and `prerelease` enabled and a numeric, increasing tag such as `desktop-v0.1.1`. The workflow stages the MSI, NSIS installer, detached updater signatures, checksums and `latest.json` as draft release assets. Tauri verifies updates with the public key embedded in the app. Windows may warn about the publisher when running a beta installer.

For stable rollout, configure the Azure Public Trust certificate profile and scope the GitHub OIDC identity to that profile. With Windows publisher signing enabled, Tauri's bundler signs the executable and installers before it creates the detached updater signatures.

Publish the manifest at the configured HTTPS URL only after release approval and after verifying that both versioned installer URLs are anonymously downloadable and match the reviewed checksums. Include a real Windows upgrade and a Sandbox recording-to-notes check in release acceptance. Current installs without the updater need the new installer once.

### Production Desktop API Enablement

There is no desktop enablement input. The routes are always mounted and any signed-in account can complete the desktop OAuth flow, so a beta window is now a product decision (what the app advertises and who is handed a build) rather than a Terraform variable.

Sign-in requires an explicit approval in the browser, on a consent page that lists the requested scopes. The access boundary is that approval plus the desktop token and its scopes. Each registered source in a recording is bounded to one `MAXIMUM_MEETING_DURATION` of declared audio. Anything narrower, per-user quotas for instance, belongs in the personal upload path shared with the portal, not in a desktop-only gate.

## Local Commands

Run these commands from the repository root. To reproduce the Windows check, use a clean checkout and run `yarn desktop:ci` before installing root dependencies. The Windows job installs only `apps/desktop`. Its TypeScript configuration resolves the shared action schemas against Desktop’s own Zod development dependency. Keep portal-only formatting out of the shared URL helpers.

```powershell
yarn desktop:ci
yarn test:desktop:coverage
yarn desktop:package
yarn desktop:artifacts --write
yarn desktop:smoke:native
```

`yarn desktop:smoke:native` requires `tauri-driver` and Microsoft Edge WebDriver on `PATH`.
Set `CHRONOTE_DESKTOP_WEBDRIVER_DIR` to a local driver directory if EdgeDriver is not globally installed.

## Release Tagging

Use desktop-specific tags:

```text
desktop-v0.1.0-beta.1
desktop-v0.1.0-beta.2
desktop-v0.1.0
```

Do not reuse backend/web release tags for desktop binaries.

## Signing Plan

Two signing concerns are intentionally separate:

- Windows Authenticode signing: makes Windows trust the installer/executable publisher.
- Tauri updater signing: lets installed clients verify update artifacts.

Remaining deferred decisions:

- Tauri updater key custody and rotation.
- Beta/stable updater endpoint layout.

Recommended Authenticode provider:

- Use [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/overview), formerly Azure Trusted Signing, for Windows Authenticode signing.
- Start with the Basic SKU. Microsoft lists it as 5,000 signatures/month with one public and one private certificate profile type, which is enough for Chronote's expected Windows release cadence.
- Pricing checked through Azure Retail Prices on 2026-06-08: Basic account is $9.99/month, Premium account is $99.99/month, and signature overage is $0.005/signature.
- Billing starts when the Artifact Signing account is created, and Microsoft says SKU charges are not prorated. Create the account only when ready to validate signing.
- Public Trust signing is currently limited to organizations in the USA, Canada, the European Union, and the United Kingdom, plus individual developers in the USA and Canada.
- Identity validation is the slow path. Microsoft documents 1 to 20 business days, possibly longer if more documents are requested.
- Prefer Artifact Signing over a checked-in or CI-stored PFX because certificate lifecycle and keys stay in Microsoft's managed HSM-backed service.

Recommended GitHub packaging integration:

1. Create an Artifact Signing account, complete public identity validation for the publisher entity, and create a Public Trust certificate profile.
2. Grant only the release workflow identity the `Artifact Signing Certificate Profile Signer` role.
3. Prefer GitHub OIDC through `azure/login` instead of a long-lived `AZURE_CLIENT_SECRET` when configuring the protected `desktop-release` environment.
4. Add environment-scoped signing configuration for the endpoint, signing account name, and certificate profile name.
5. Use Azure's Artifact Signing GitHub Action after Tauri packaging and before release upload so the workflow stays on OIDC instead of long-lived client secrets.
6. Timestamp every Authenticode signature with `http://timestamp.acs.microsoft.com`; Artifact Signing certificates are short-lived, so timestamping is required for signatures to remain valid beyond the certificate validity window.
7. Set `DESKTOP_SIGNING_ENABLED=true` only after the provider setup and timestamped signature validation are verified.
8. Verify both the installer and installed executable signatures before promoting any stable release.

Stable release blockers:

- Authenticode signing enabled through the protected `desktop-release` environment.
- Signed artifact validation in CI.
- Updater artifact signing if updater is enabled.

## QA Card: Windows Installer Smoke

Purpose: verify the installer lifecycle and real-device recorder path before broad beta or stable release.

Prerequisites:

- A Windows test machine that has not already installed the same Chronote Desktop build, or a machine where the previous build was removed first.
- Any Chronote account that can sign in with Discord.
- A working microphone and a local audio source, such as a browser tab playing a short test clip.
- The release MSI or NSIS artifact plus `SHA256SUMS.txt` from the draft GitHub Release.

Smoke steps:

1. Verify the downloaded installer checksum against `SHA256SUMS.txt`.
2. Install the generated desktop artifact.
3. Launch Chronote Desktop from the Start menu.
4. Sign in with the Chronote test account.
5. Verify microphone and system/output devices are listed.
6. Record at least 15 seconds with microphone input and system audio playing.
7. Confirm both source meters move. With English (US) speech installed, enable local captions, check both track labels and clear the draft. Confirm the timer keeps running. On a machine without that recognizer, check the warning and the recording controls.
8. Stop and upload.
9. Open the created meeting during processing and verify the final notes in Desktop and the portal.
10. Confirm the meeting appears in My meetings. Open the transcript, search for a known phrase and compare it with the test clip.
11. Verify both input labels and the server’s expected speaker separation setting. Check that restricted transcripts and audio stay unavailable.
12. Sign out and relaunch to verify session clearing.
13. Close the app, uninstall it, and confirm the Start menu entry is removed.
14. Reboot or sign out/in if Windows keeps stale shortcuts, then confirm Chronote Desktop no longer launches.

Pass criteria:

- Install completes without requiring developer tools or local source checkout.
- Launch, sign-in, recording, upload, and meeting navigation work against `https://api.chronote.gg` and `https://chronote.gg`.
- Uninstall removes the app entry and does not leave a launchable stale installation.

Failure capture:

- Record installer filename, checksum status, Windows version, installer type, and whether the artifact was signed.
- Capture app logs and upload/meeting IDs only in private support or ops notes; do not post tokens or signed upload fields in public issues.

## Rollback Checklist

For a bad desktop beta release:

1. Mark the GitHub Release as draft or delete the release assets.
2. Remove or replace updater metadata if updater support has been enabled.
3. Revoke desktop API access for affected beta users if necessary.
4. Publish a fixed beta tag or communicate the rollback path to testers.
5. Capture the failure mode in #249 or a linked subissue.

## Security and Privacy Review Items

- Tauri capabilities stay minimal.
- CSP is reviewed before stable release.
- `open_external_url` only opens `http` and `https` URLs.
- Desktop OAuth uses browser PKCE and localhost callback, not embedded Discord credentials.
- Tokens stay in the OS keyring for normal builds.
- Test session hooks are feature-gated and not enabled for release builds.
- Synthetic audio is feature-gated and not enabled for release builds.
- Support logs must redact tokens, upload tokens, and signed upload fields.
- User docs must explain that system audio capture can include notifications and other app audio.
