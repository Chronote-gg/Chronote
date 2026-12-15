import type {
  DesktopLibraryFilter,
  DesktopEditState,
  PersonalMeetingChange,
} from "../../src/types/desktopMeetings";
import type { ActionArgs } from "./studioActions";
import type { Example, Scenario } from "./studioData";

type Query = DesktopLibraryFilter & {
  kind: string;
  text?: string;
  id?: string;
  meetingId?: string;
  serverId?: string;
  afterEventId?: string;
  cursor?: string;
};
type Args = {
  query: Query;
  title?: string;
  tags?: string[];
  url?: string;
  recordingId?: string;
  userId?: string;
  confirmDestination?: boolean;
  selectionId?: string;
  id: string;
  requestId?: string;
  consent?: {
    userId: string;
    permission: "edit" | "playback" | ActionArgs["channel"];
  };
  request?: {
    id: string;
    serverId: string;
    change: PersonalMeetingChange;
    expected: DesktopEditState;
  };
  format?: string;
  contents?: string;
  compact?: boolean;
  pinned?: boolean;
  enabled?: boolean;
  startedAt?: string;
  after?: number;
  meeting?: { id: string; serverId: string };
};
type Handler = (event: { payload: unknown }) => void;

// This function is serialized by Playwright and also drives the offline preview.
// All state belongs to the current document and every command stays local.
export function installStudioFixture(options: Scenario) {
  const { meetings, created, servers } = options.data;
  const waitFor = (name: string) =>
    new Promise<void>((resolve) =>
      window.addEventListener(name, () => resolve(), { once: true }),
    );
  const recorderReady = options.holdRecorderStatus
    ? waitFor("studio-recorder-ready")
    : undefined;
  let recorderUnavailable = options.recorderUnavailable;
  async function transferStep(event: string, delay: number) {
    if (options.holdTransfer) await waitFor(event);
    else if (options.preview)
      await new Promise<void>((resolve) => window.setTimeout(resolve, delay));
  }
  const devices = [
    {
      id: "mic-default",
      name: "USB Podcast Mic",
      direction: "input",
      isDefaultCommunications: true,
    },
    {
      id: "mic-webcam",
      name: "Webcam Microphone",
      direction: "input",
      isDefaultCommunications: false,
    },
    {
      id: "speaker-default",
      name: "Studio Headphones",
      direction: "output",
      isDefaultCommunications: true,
    },
    {
      id: "speaker-hdmi",
      name: "HDMI Display Audio",
      direction: "output",
      isDefaultCommunications: false,
    },
  ];
  const user = {
    id: "user-visual",
    username: options.preview ? "Demo" : "Visual Tester",
    avatar: null,
    scopes: options.readOnlyProfile
      ? ["profile:read", "personal_uploads:write"]
      : ["profile:read", "personal_uploads:write", "meetings:read"],
  };
  const grants = {
    edit: "personal_meetings:write",
    playback: "audio:read",
    ask: "ask:write",
    chats: "ask_shares:write",
    sharing: "meeting_shares:write",
    corrections: "notes_corrections:write",
  };
  const actionsAvailable = Boolean(options.preview || options.actions);
  function grantedScopes() {
    if (options.preview || options.actions?.approved)
      user.scopes.push(
        grants.ask,
        grants.chats,
        grants.sharing,
        grants.corrections,
      );
    if (options.allowAudio || options.preview)
      user.scopes.push(grants.playback);
    if (options.editAllowed || options.preview) user.scopes.push(grants.edit);
  }
  grantedScopes();
  let actions: ReturnType<Window["studioActions"]> | undefined;
  const draft =
    "This draft is preserved and paused. Recovery is not available yet.";
  const listeners = new Map<string, Set<Handler>>();
  const uploadId = "00000000-0000-4000-8000-000000000001";
  let signedIn = Boolean(options.preview || options.signedIn);
  let active = false;
  let startedAt = "";
  let uploadStatusChecks = 0;
  let updateChecks = 0;
  let offered = options.update;
  let offline = Boolean(options.lostNetwork);
  let libraryDenied = false;
  let transcriptDenied = false;
  let liveError: string | null = null;
  let legacy = Boolean(options.legacyRecording);
  let retained = Boolean(options.paused || legacy);
  let muted = Boolean(options.silent);
  let captions: Example["turns"] = [];
  let localEnabled = false;
  let title = created.title;
  let failDetails = false;
  let savedTitle: string | null = created.title;
  let tags = created.tags;
  let timer: number | undefined;
  let captionTimer: number | undefined;

  function emit(name: string, payload: unknown) {
    listeners.get(name)?.forEach((handler) => handler({ payload }));
  }
  function log(name: string, value: string) {
    if (!options.preview) window.localStorage.setItem(name, value);
  }
  function hint(message: string) {
    window.dispatchEvent(new CustomEvent("preview-hint", { detail: message }));
  }
  async function listen(name: string, handler: Handler) {
    const set = listeners.get(name) ?? new Set<Handler>();
    set.add(handler);
    listeners.set(name, set);
    return () => set.delete(handler);
  }

  function matches(m: Example, q: Query) {
    if (q.scope.kind === "personal" && !m.personal) return false;
    if (q.scope.kind === "guild" && m.serverId !== q.scope.serverId)
      return false;
    if (!q.includeArchived && q.archivedOnly !== m.archived) return false;
    if (q.channelId && q.channelId !== m.channelId) return false;
    if (q.attendedOnly && !m.attended) return false;
    if (
      q.tags?.length &&
      !q.tags.every((tag) =>
        m.tags.some((t) => t.toLowerCase() === tag.toLowerCase()),
      )
    )
      return false;
    return matchesDate(m.timestamp, q);
  }
  function matchesDate(timestamp: string, q: Query) {
    const age = Date.now() - Date.parse(timestamp);
    if (q.range === "today" && age >= 86400000) return false;
    if (q.range === "past_7_days" && age >= 7 * 86400000) return false;
    return (
      (!q.startDate || timestamp >= q.startDate) &&
      (!q.endDate || timestamp <= q.endDate)
    );
  }
  let releaseLookup: (() => void) | undefined;
  function browse(query: Query) {
    if (query.scope.kind === "guild") {
      log("lastServerLookup", query.scope.serverId);
      if (options.holdServerLookup)
        return new Promise((resolve) => {
          releaseLookup = () => resolve(pageOfMeetings(query));
        });
    }
    return pageOfMeetings(query);
  }
  function pageOfMeetings(query: Query) {
    const filtered = meetings.filter((m) => matches(m, query));
    const index = Number(query.cursor ?? 0);
    const end = index + (options.pageSize ?? 30);
    return {
      searchAvailable: !options.searchDisabled,
      actionsAvailable,
      meetings: filtered.slice(index, end),
      servers,
      nextCursor: filtered.length > end ? String(end) : null,
    };
  }
  function search(query: Query) {
    if (options.searchDisabled) throw "temporarily_unavailable";
    const text = query.text?.trim().toLowerCase() || "";
    const found = meetings.filter(
      (m) =>
        matches(m, {
          ...query,
          range: "all",
          archivedOnly: false,
          attendedOnly: false,
        }) &&
        [m.title, m.summary, m.notes].some((v) =>
          v?.toLowerCase().includes(text),
        ),
    );
    const index = Number(query.cursor ?? 0);
    const end = index + (options.pageSize ?? 8);
    return {
      partial: true,
      keywordOnly: true,
      hits: found.slice(index, end).map((m) => {
        const notes =
          m.notes
            .split("\n")
            .find((line) => line.toLowerCase().includes(text)) ||
          m.summary ||
          m.notes.split("\n")[0];
        return {
          key: { id: m.id, serverId: m.serverId },
          title: m.title,
          startedAt: m.timestamp,
          source: m.serverName,
          archived: m.archived,
          excerpt: notes.slice(0, 220),
        };
      }),
      nextCursor: found.length > end ? String(end) : null,
    };
  }
  const versions = new Map<string, DesktopEditState>();
  let writes = 0;
  function revision(item: Example): DesktopEditState | undefined {
    if (!item.personal || options.viewer || item.status !== "complete") return;
    return (
      versions.get(item.id) ?? {
        contentRevision: 0,
        notesVersion: 1,
        accessVersion: 0,
        archived: item.archived,
      }
    );
  }
  function editedNotes(
    current: string,
    change: Extract<PersonalMeetingChange, { kind: "notes" }>,
  ) {
    if (change.mode === "replace") return change.notes.trim();
    const source = [change.sourceName, change.sourceUrl]
      .filter(Boolean)
      .join(" - ");
    const parts = [current, "## Imported notes"];
    if (source) parts.push("Source: " + source);
    parts.push(change.notes.trim());
    return parts.filter(Boolean).join("\n\n");
  }
  function applyEdit(
    item: Example,
    change: PersonalMeetingChange,
    edit: DesktopEditState,
  ) {
    if (change.kind === "archive") {
      edit.archived = change.archived;
      item.archived = change.archived;
    } else if (change.kind === "tags") {
      if (
        change.expectedTags.length !== item.tags.length ||
        change.expectedTags.some((tag, index) => tag !== item.tags[index])
      )
        throw "meeting_changed";
      item.tags = change.tags;
    } else {
      edit.contentRevision++;
      if (change.kind === "rename")
        item.title = change.name.trim().replace(/\s+/g, " ");
      else {
        edit.notesVersion++;
        item.notes = editedNotes(item.notes, change);
      }
    }
  }
  function editMeeting({ request }: Args) {
    if (!request || !user.scopes.includes("personal_meetings:write"))
      throw "insufficient_scope";
    const item = meetings.find(
      (m) => m.id === request.id && m.serverId === request.serverId,
    );
    const current = item && revision(item);
    if (!item || !current) throw "meeting_unavailable";
    if (offline) throw "temporarily_unavailable";
    if (
      options.conflict ||
      current.contentRevision !== request.expected.contentRevision
    )
      throw "meeting_changed";
    const { change } = request;
    const edit = { ...current };
    applyEdit(item, change, edit);
    versions.set(item.id, edit);
    log("edits", String(++writes));
    if (options.dropEditReceipt) throw "edit_unconfirmed";
    if (change.kind === "tags") return { tags: item.tags, edit };
    if (change.kind === "rename") return { title: item.title, edit };
    if (change.kind === "notes") return { notes: item.notes, edit };
    return { edit };
  }
  let holdApproval = options.holdFirstApproval;
  let pending: { requestId: string; cancel: () => void } | undefined;
  function login(args: Args) {
    const { requestId } = args;
    if (!requestId) throw new Error("Missing request ID.");
    if (holdApproval) {
      holdApproval = false;
      return new Promise<never>((_, reject) => {
        pending = {
          requestId,
          cancel: () => reject("desktop_login_cancelled"),
        };
      });
    }
    approve(args);
    signedIn = true;
    return { user: { ...user }, sessionPersisted: true };
  }

  function approve(args: Args) {
    const consent = args?.consent;
    if (!consent) return;
    if (consent.userId !== user.id) throw "Wrong account.";
    if (consent.permission === "playback" && options.cancelPlayback)
      throw "Audio approval canceled.";
    if (consent.permission === "edit" && options.cancelEdit)
      throw "Edit approval canceled.";
    user.scopes = [...user.scopes, grants[consent.permission]];
    log("approval", consent.permission);
  }
  function read({ query }: Args) {
    log("lastRead", query.kind);
    if (libraryDenied) throw "insufficient_scope";
    if (offline) throw new Error("Offline");
    if (query.kind === "browse") return browse(query);
    if (query.kind === "search") return search(query);
    const item = meetings.find(
      (m) =>
        m.serverId === query.serverId &&
        (query.kind === "live"
          ? m.meetingId === query.meetingId
          : m.id === query.id),
    );
    if (!item) throw "meeting_unavailable";
    if (query.kind === "live") {
      if (liveError) throw liveError;
      if (item.status !== "in_progress") throw "live_unavailable";
    }
    if (query.kind === "detail") return detail(item);
    return transcript(item, query);
  }

  function detail(item: Example) {
    return {
      ...item,
      delivery: actions?.delivery(item.id),
      edit: revision(item),
      actionsAvailable,
      notesVersion: versions.get(item.id)?.notesVersion ?? 1,
      personalShares:
        item.personal && !options.viewer
          ? (actions?.counts(item.id) ??
            options.personalShares ?? { people: 0, servers: 0 })
          : undefined,
      transcriptEnabled: item.transcriptEnabled && !transcriptDenied,
      askLinkAvailable: !item.personal && item.status === "complete",
    };
  }

  function transcript(item: Example, query: Query) {
    if (transcriptDenied || !item.transcriptEnabled)
      throw "meeting_unavailable";
    const skip = item.turns.findIndex((t) => t.id === query.afterEventId) + 1;
    const size = query.kind === "live" ? 3 : item.turns.length;
    const events = item.turns.slice(skip, skip + size);
    const chapters =
      item.chapters ??
      (item.id === created.id
        ? [
            { seconds: 444, title: "Recording controls" },
            { seconds: 488, title: "Meeting notes" },
            { seconds: 516, title: "Offline recovery" },
          ]
        : []);
    return {
      events,
      audioStartOffsetSeconds: options.playbackOffset ?? 0,
      chapters,
      hasMore: skip + size < item.turns.length,
      nextAfterEventId: events.at(-1)?.id,
    };
  }

  function emitSignals() {
    const seconds = Date.now() / 1000;
    const parts = [
      ["owner_mic", 0.74],
      ["system_output", 0.41],
    ] as const;
    for (const [sourceId, fixed] of parts) {
      const pulse =
        sourceId === "owner_mic"
          ? Math.sin(seconds * 1.2)
          : Math.cos(seconds * 1.2);
      const strength =
        (0.45 + 0.45 * Math.abs(Math.sin(seconds * 7))) *
        (0.32 + Math.max(0, pulse) * 0.68);
      const level = options.preview ? strength : fixed;
      const peakLevel = muted && sourceId === "system_output" ? 0 : level;
      emit("recording-source-signal", {
        sourceId,
        peakLevel,
        rmsLevel: peakLevel * 0.35,
        sampleCount: 48000,
        updatedAtEpochMs: Date.now(),
      });
    }
  }
  function setDetails(args: Pick<Args, "title" | "tags">) {
    savedTitle = args.title || null;
    title = savedTitle ?? "Personal recording";
    tags = args.tags ?? [];
    return { title: savedTitle, tags };
  }
  function saveRecordingDetails(args: Args) {
    if (!active || args.startedAt !== startedAt || failDetails)
      throw new Error("Recording unavailable");
    return setDetails(args);
  }
  function start(args: Pick<Args, "title" | "tags">) {
    active = true;
    uploadStatusChecks = 0;
    captions = created.turns.slice(0, 5);
    if (options.interim) captions[4] = { ...captions[4], draft: true };
    localEnabled = Boolean(options.preview && args === created);
    const details = setDetails(args);
    const lead = options.preview ? 482000 : 0;
    startedAt = new Date(Date.now() - lead).toISOString();
    timer = window.setInterval(emitSignals, 100);
    if (options.preview) {
      captionTimer = window.setInterval(() => {
        if (localEnabled && captions.length < created.turns.length) {
          captions.push(created.turns[captions.length]);
        }
      }, 7300);
    }
    return { isRecording: true, startedAt, details };
  }
  function localCaptions(args: Args) {
    if (!active || args.startedAt !== startedAt)
      throw new Error("recording_ended");
    if (args.enabled !== undefined) {
      localEnabled = args.enabled;
      log("local-caption-mode", String(localEnabled));
    }
    const empty = { events: [], revision: 0 };
    if (!localEnabled) return { ...empty, status: "off" };
    if (options.localSpeech === "missing")
      return { ...empty, status: "unavailable" };
    const events = captions.slice(args.after ?? 0).map((turn) => ({
      ...turn,
      speaker: turn.speaker === "Me" ? "Me" : "System/Other",
    }));
    return {
      status: options.localSpeech === "slow" ? "partial" : "live",
      events,
      revision: captions.length,
    };
  }

  function progress() {
    const sealed = Math.floor((Date.now() - Date.parse(startedAt)) / 60000) * 2;
    return {
      startedAt,
      sealed,
      uploaded: Math.max(sealed - (offline ? 2 : 0), 0),
      failed: offline ? 2 : 0,
    };
  }
  async function stop() {
    await transferStep("studio-inputs-stopped", 280);
    active = false;
    window.clearInterval(timer);
    window.clearInterval(captionTimer);
    emit("recording-sources-stopped", startedAt);
    await transferStep("studio-upload-finished", 1100);
    if (offline) {
      legacy = false;
      retained = true;
      throw new Error(
        "Upload interrupted. This recording was saved on your computer.",
      );
    }
    if (options.paused)
      return { job: { uploadId, status: "paused", errorMessage: draft } };
    return { job: { uploadId, status: "queued" } };
  }
  function status() {
    if (offline) throw new Error("Offline");
    uploadStatusChecks++;
    log("uploadStatusChecks", String(uploadStatusChecks));
    const linked = {
      meetingGuildId: created.serverId,
      channelIdTimestamp: created.id,
    };
    if (options.longProcessing)
      return { job: { uploadId, status: "processing" } };
    if (options.pausedOnPoll)
      return {
        job: { uploadId, status: "paused", ...linked, errorMessage: draft },
      };
    if (uploadStatusChecks === 1 && !options.preview)
      return { job: { uploadId, status: "processing" } };
    const ready = options.preview || uploadStatusChecks >= 3;
    const item = {
      ...created,
      title,
      tags,
      status: ready ? "complete" : "processing",
      notes: ready ? created.notes : "",
    };
    const index = meetings.findIndex((m) => m.id === item.id);
    if (index < 0) meetings.unshift(item);
    else meetings[index] = item;
    return { job: { uploadId, ...linked, status: item.status } };
  }
  let holdScan = options.holdSavedScan;
  async function saved() {
    if (holdScan) {
      holdScan = false;
      await waitFor("studio-files-ready");
      return [];
    }
    const folders = options.filesOnly
      ? [
          {
            recordingId: "f1135000-0000-4000-8000-000000000001",
            status: "files_only",
            confirmDestination: false,
            retainedAt: created.timestamp,
            tags: [],
            sources: [],
            localPath: "C:\\Recordings\\f1135000-0000-4000-8000-000000000001",
          },
        ]
      : [];
    if (!retained) return folders;
    return [
      ...folders,
      {
        recordingId: "original-recording",
        confirmDestination: legacy,
        title: options.paused ? "Saved planning call" : title,
        startedAt:
          startedAt ||
          new Date(Date.parse(created.timestamp) - 10 * 60_000).toISOString(),
        stoppedAt: created.timestamp,
        retainedAt: created.timestamp,
        tags: options.paused ? ["Planning"] : tags,
        status: options.paused ? "paused" : "failed_upload",
        errorMessage: options.paused ? draft : null,
        localPath: "C:\\Recordings\\original-recording",
        sources: [
          {
            sourceId: "owner_mic",
            kind: "owner_mic",
            label: "Me",
            fileSize: 1048576,
            segmentCount: 10,
            uploadedSegmentCount: 8,
          },
        ],
      },
    ];
  }
  function retry({ userId, confirmDestination }: Args) {
    log("retryDestination", String(confirmDestination));
    if (userId !== user.id || confirmDestination !== legacy)
      throw new Error("Check the upload account.");
    if (options.paused || offline)
      throw new Error("Recording remains saved locally.");
    retained = false;
    uploadStatusChecks = 0;
    return { job: { uploadId, status: "queued" } };
  }
  let sample:
    | {
        id: string;
        name: string;
        size: number;
        confirming: boolean;
        title?: string;
        tags: string[];
      }
    | undefined;
  let imports = 0;
  function selectFile() {
    if (options.cancelFilePicker) return null;
    sample = {
      id: "selected-file",
      name: "Studio review.wav",
      size: 12582912,
      confirming: false,
      tags: [],
    };

    return sample;
  }
  async function importFile(args: Args) {
    const file = sample;
    if (active || !file || args.selectionId !== file.id)
      throw new Error("Choose a file first.");
    if (offline)
      throw new Error("No connection. Your original file has not changed.");
    if (!file.confirming) {
      imports++;
      log("fileTransfers", String(imports));
      file.title = args.title || "Personal upload";
      file.tags = args.tags ?? [];
      for (const percent of [16, 48, 79, 100]) {
        await new Promise((resolve) =>
          window.setTimeout(resolve, options.preview ? 400 : 120),
        );
        emit("media-upload-progress", { selectionId: file.id, percent });
      }
      if (options.dropImportReceipt) {
        sample = { ...file, confirming: true };
        throw new Error(
          "The file was sent. Check the original upload again to confirm your meeting.",
        );
      }
    }
    title = file.title ?? "Personal upload";
    tags = file.tags;
    uploadStatusChecks = 0;
    sample = undefined;
    return { job: { uploadId, status: "queued" } };
  }
  // Generate a silent mono WAV so browser tests exercise the real media controls offline.
  function silence(seconds: number) {
    const count = Math.max(1, Math.floor(seconds * 8000));
    const bytes = new Uint8Array(44 + count);
    const wav = new DataView(bytes.buffer);
    const label = (index: number, value: string) =>
      bytes.set(new TextEncoder().encode(value), index);
    label(0, "RIFF");
    wav.setUint32(4, 36 + count, true);
    label(8, "WAVEfmt ");
    wav.setUint32(16, 16, true);
    wav.setUint16(20, 1, true);
    wav.setUint16(22, 1, true);
    wav.setUint32(24, 8000, true);
    wav.setUint32(28, 8000, true);
    wav.setUint16(32, 1, true);
    wav.setUint16(34, 8, true);
    label(36, "data");
    wav.setUint32(40, count, true);
    bytes.fill(128, 44);
    return new Blob([bytes], { type: "audio/wav" });
  }
  const files = new Map<string, string>();
  let opened = 0;
  function openAudio({ meeting }: Args) {
    if (offline) throw "audio_unavailable";
    const item = meetings.find(
      (m) => m.id === meeting?.id && m.serverId === meeting.serverId,
    );
    if (
      active ||
      !item?.audioAvailable ||
      !user.scopes.includes("audio:read") ||
      options.denyAudio
    )
      throw "audio_denied";
    const audioStartOffsetSeconds = options.playbackOffset ?? 0;
    const id = "player-" + ++opened;
    const url = URL.createObjectURL(
      options.playbackSample
        ? new Blob([new Uint8Array(options.playbackSample)], {
            type: "audio/wav",
          })
        : silence(item.duration - audioStartOffsetSeconds),
    );
    files.set(id, url);
    log("playerOpen", id);
    return { id, audioStartOffsetSeconds };
  }
  function closeAudio({ id }: Args) {
    const url = files.get(id);
    if (url) URL.revokeObjectURL(url);
    files.delete(id);
    log("playerClose", id);
  }
  function convertFileSrc(id: string, scheme: string) {
    const url = files.get(id);
    if (scheme !== "chronote-audio" || !url) throw Error();
    return url;
  }
  const commands: Record<string, (args: Args) => unknown> = {
    save_meeting_copy: ({ format, contents }) => {
      if (options.preview) {
        throw "Preview only. In Desktop you’ll choose where to save the file.";
      }
      log("pickerOpened", format ?? "");
      if (options.cancelSave) return false;
      log("copyContents", contents ?? "");
      return true;
    },
    edit_personal_meeting: editMeeting,
    open_recording_audio: openAudio,
    close_recording_audio: closeAudio,
    choose_media_file: selectFile,
    clear_media_file: () => {
      sample = undefined;
    },
    import_media_file: importFile,
    get_session: () => (signedIn ? user : null),
    login,
    cancel_login: ({ requestId }) => {
      if (!pending || pending.requestId !== requestId)
        throw new Error("No active request.");
      pending.cancel();
      pending = undefined;
      log("canceledApproval", "true");
    },
    logout: () => {
      signedIn = false;
      sample = undefined;
    },
    list_audio_devices: () => devices,
    get_recording_status: async () => {
      await recorderReady;
      if (recorderUnavailable) throw new Error("Recorder unavailable");
      return {
        isRecording: active,
        mediaFile: sample,
        details: active ? { title: savedTitle, tags } : undefined,
        startedAt: active ? startedAt : undefined,
      };
    },
    get_recording_progress: progress,
    local_captions: localCaptions,
    read_desktop_meetings: read,
    start_recording: start,
    save_recording_details: saveRecordingDetails,
    stop_and_upload_recording: stop,
    get_upload_status: status,
    list_retained_recordings: async () => ({
      recordings: await saved(),
      otherAccount: Boolean(options.otherAccount),
    }),
    retry_retained_recording: retry,
    delete_retained_recording: ({ recordingId }) => {
      if (recordingId !== "original-recording")
        throw new Error("Unknown recording");
      log("deleted", recordingId);
      retained = false;
    },
    open_retained_recording: () => {
      log("retainedAction", "open_retained_recording");
      hint("The Windows app opens the recording folder here.");
    },
    desktop_updates_enabled: () => Boolean(options.update),
    check_desktop_update: () => {
      log("updateChecks", String(++updateChecks));
      if (offline) throw new Error("Update service offline.");
      return offered ?? null;
    },
    install_desktop_update: () => {
      offered = undefined;
      throw new Error("The update is no longer available.");
    },
    open_external_url: ({ url }) => {
      log("lastPortal", url ?? "");
      hint("Opens in Chronote online. This preview stays offline.");
    },
    close_window: () => hint("Close this browser tab to leave the preview."),
    set_compact_window: ({ compact }) => {
      if (!compact) window.sessionStorage.removeItem("fixture-pin");
      return window.sessionStorage.getItem("fixture-pin") === "true";
    },
    pin_compact_window: ({ pinned }) => {
      window.sessionStorage.setItem("fixture-pin", String(pinned));
      hint("The Windows app pins Compact above other windows.");
    },
    start_window_drag: () => null,
    minimize_window: () => hint("Use the window controls in the Windows app."),
    toggle_maximize_window: () =>
      hint("Use the window controls in the Windows app."),
  };
  async function invoke(name: string, args: Args | ActionArgs) {
    if (args && "channel" in args) {
      if (
        name !== "desktop_action" ||
        !actionsAvailable ||
        args.userId !== user.id ||
        !user.scopes.includes(grants[args.channel])
      )
        throw "insufficient_scope";
      if (offline) throw "temporarily_unavailable";
      actions ??= window.studioActions({ options, versions, log, hint });
      const result = actions.run(args);
      if (
        options.actions?.holdWrite &&
        ["apply", "visibility", "rotate", "grants"].includes(args.request.kind)
      )
        await waitFor("studio-write-response");
      return result;
    }
    const handler = commands[name];
    if (!handler) throw new Error("Unknown simulated command " + name);
    return handler(args);
  }
  function updateDiscordCall(status: Example["status"]) {
    const live = meetings.find((m) => m.meetingId === "active-room");
    if (!live) return;
    live.status = status;
    live.duration = 1250;
    if (status === "complete") {
      live.title = "Summer showcase";
      live.notes = "## Venue chosen\n\nWe reserved the covered courtyard.";
    }
  }
  window.addEventListener("studio-simulate", (event) => {
    if (!(event instanceof CustomEvent)) return;
    const { name, payload } = event.detail;
    if (name === "release-server-lookup") {
      releaseLookup?.();
      releaseLookup = undefined;
      return;
    }
    if (name === "fail-details") {
      failDetails = payload;
      return;
    }
    if (name === "recorder-unavailable") {
      recorderUnavailable = payload;
      return;
    }
    if (name === "offline") {
      offline = payload;
      return;
    }
    if (name === "local-lines") {
      if (localEnabled && payload.startedAt === startedAt)
        captions.push(...payload.events);
      return;
    }
    if (name === "discord-status") {
      updateDiscordCall(payload);
      return;
    }
    if (name === "live-error") {
      liveError = payload;
      return;
    }
    if (name === "deny-transcript") {
      transcriptDenied = payload;
      return;
    }
    if (name === "deny-library") {
      libraryDenied = payload;
      return;
    }
    if (name === "mute-system") {
      muted = payload;
      return;
    }
    emit(name, payload);
  });
  Object.defineProperty(window, "__TAURI__", {
    value: { core: { invoke, convertFileSrc }, event: { listen } },
  });
  if (options.preview && !retained) start(created);
}
