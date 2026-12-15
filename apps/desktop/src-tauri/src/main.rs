#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

mod audio;
mod browser_login;
mod captions;
mod crypto;
#[cfg(windows)]
mod desktop_update;
mod media_import;
mod meeting_export;
mod playback;
mod recording_account;
mod recording_checkpoint;
mod recording_details;
mod recording_upload;
mod retained_files;
#[cfg(feature = "test-hooks")]
mod smoke_login;
mod studio;
use recording_account::RecordingAccount;
use recording_details::RecordingDetails;
use recording_upload::{submit_recording_manifest, upload_segment_file};
#[cfg(feature = "test-hooks")]
use smoke_login::session_entry;

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use audio::{AudioDevice, CaptureDirection, CaptureHandle, CaptureSegment, CaptureSignalLevel};
use chrono::{SecondsFormat, TimeZone, Utc};
use crypto::{pkce_challenge, random_url_token, sha256_file};
use directories::ProjectDirs;
use reqwest::multipart::{Form, Part};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use tauri::{Emitter, Manager, State};
use tokio::sync::mpsc as async_mpsc;
use url::Url;
use uuid::Uuid;

#[cfg(not(feature = "test-hooks"))]
const KEYRING_SERVICE: &str = "Chronote Desktop";
#[cfg(any(not(feature = "test-hooks"), test))]
const KEYRING_ACCOUNT: &str = "chronote-desktop-session";
const TOKEN_REFRESH_SKEW_SECONDS: u64 = 60;
const DESKTOP_SCOPES: &str = "profile:read personal_uploads:write meetings:read";
const RECORDING_SOURCE_SIGNAL_EVENT: &str = "recording-source-signal";
const RECORDING_LIMIT_REACHED_EVENT: &str = "recording-limit-reached";
// Mirrors MAXIMUM_MEETING_DURATION on the server, which caps each registered
// source of a recording at one meeting's worth of audio. The server rejects the
// segment that would exceed it, and that rejection aborts the whole upload
// without submitting anything, so the recorder has to stop itself before
// getting there rather than discovering the limit by hitting it.
const RECORDING_SOURCE_MAX_MILLIS: u64 = 2 * 60 * 60 * 1000;
const WAV_HEADER_BYTES: u64 = 44;
const RETAINED_RECORDING_MANIFEST_FILE: &str = "recording.json";
const RETAINED_RECORDING_MANIFEST_VERSION: u32 = 2;
const RECORDING_SEGMENT_SECONDS: u64 = 60;
const RETAINED_RECORDING_STATUS_PAUSED: &str = "paused";
const PAUSED_DRAFT_MESSAGE: &str =
    "This draft is preserved and paused. Recovery is not available yet.";
const RETAINED_RECORDING_STATUS_FAILED_UPLOAD: &str = "failed_upload";
const RETAINED_RECORDING_STATUS_UPLOADED_CLEANUP_FAILED: &str = "uploaded_cleanup_failed";
const UNFINISHED_CAPTURE: &str =
    "Chronote closed during recording. The last audio segment may be incomplete.";
const CONFIRMED_UPLOAD: &str = "Upload received. The local files are still on this computer.";
const RETAINED_RECORDING_STATUS_RECORDING: &str = "recording";
const RETAINED_RECORDING_STATUS_PENDING_UPLOAD: &str = "pending_upload";
const RECORDING_SEGMENT_STATUS_SEALED: &str = "sealed";
const RECORDING_SEGMENT_STATUS_UPLOADING: &str = "uploading";
const RECORDING_SEGMENT_STATUS_UPLOADED: &str = "uploaded";
const RECORDING_SEGMENT_STATUS_SUBMITTED: &str = "submitted";
const RECORDING_SEGMENT_STATUS_FAILED: &str = "failed";

#[derive(Default)]
struct AppState {
    approvals: browser_login::Approvals,
    session: Mutex<Option<DesktopSession>>,
    recording: Mutex<Option<ActiveRecording>>,
    recording_work: tokio::sync::RwLock<()>,
    last_upload: Mutex<Option<UploadJob>>,
    media: Mutex<Option<Arc<media_import::Selection>>>,
    session_refresh: tokio::sync::Mutex<()>,
    full_window: Mutex<Option<studio::WindowRestore>>,
    playback: Mutex<Option<Arc<playback::Stream>>>,
}

impl AppState {
    fn reserve_recording_work(&self) -> Result<tokio::sync::RwLockReadGuard<'_, ()>, String> {
        self.recording_work.try_read().map_err(|_| {
            "Chronote Desktop is finishing an upload or installing an update.".to_string()
        })
    }

    // Wait only for short local work, such as listing retained files. Hold the
    // exclusive guard until the submission has a receipt or is saved for retry.
    async fn reserve_submission(&self) -> Result<tokio::sync::RwLockWriteGuard<'_, ()>, String> {
        tokio::time::timeout(Duration::from_secs(5), self.recording_work.write())
            .await
            .map_err(|_| "Chronote Desktop is busy. Try again in a moment.".to_string())
    }

    fn remember_upload(&self, job: Option<&UploadJob>) {
        if let Ok(mut latest) = self.last_upload.lock() {
            *latest = job.cloned();
        }
    }

    fn refresh_upload(&self, requested_id: &str, job: &UploadJob) {
        let Ok(mut latest) = self.last_upload.lock() else {
            return;
        };
        let Some(current) = latest.as_mut() else {
            return;
        };
        // A reply can outlive its WebView, a sign-out or a later submission.
        if current.upload_id != requested_id || job.upload_id != requested_id {
            return;
        }
        if matches!(current.status.as_str(), "paused" | "failed") {
            return;
        }
        if current.status == "complete" {
            let linked =
                current.meeting_guild_id.is_some() && current.channel_id_timestamp.is_some();
            if linked || job.status != "complete" {
                return;
            }
        }
        current.clone_from(job);
    }
}

struct ActiveRecording {
    captions: captions::Controller,
    started_at: String,
    mic_device_id: Option<String>,
    output_device_id: Option<String>,
    directory: PathBuf,
    manifest: SharedRecordingManifest,
    segment_tx: async_mpsc::UnboundedSender<SealedSegmentEvent>,
    upload_task: tauri::async_runtime::JoinHandle<()>,
    sources: Vec<RecordingSourceHandle>,
}

struct RecordingSourceHandle {
    capture: CaptureHandle,
    signal_relay: JoinHandle<()>,
    segment_relay: JoinHandle<()>,
}

type SharedRecordingManifest = Arc<Mutex<RetainedRecordingManifest>>;

#[derive(Clone)]
struct RecordingSourceDefinition {
    source_id: String,
    kind: String,
    label: String,
}

#[derive(Clone)]
struct SealedSegmentEvent {
    source_id: String,
    path: PathBuf,
    segment: CaptureSegment,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopUser {
    id: String,
    username: String,
    avatar: Option<String>,
    scopes: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopSession {
    #[serde(default)]
    api_base_url: String,
    access_token: String,
    refresh_token: String,
    expires_at: u64,
    user: DesktopUser,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: u64,
    refresh_token: String,
    scope: String,
    user: TokenUser,
}

#[derive(Deserialize)]
struct TokenUser {
    id: String,
    username: String,
    avatar: Option<String>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingStatus {
    is_recording: bool,
    is_uploading: bool,
    started_at: Option<String>,
    mic_device_id: Option<String>,
    output_device_id: Option<String>,
    details: Option<RecordingDetails>,
    last_upload: Option<UploadJob>,
    media_file: Option<media_import::FileSummary>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingLimitReached {
    source_id: String,
    limit_millis: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingSourceSignal {
    source_id: String,
    kind: String,
    label: String,
    peak_level: f32,
    rms_level: f32,
    sample_count: u64,
    updated_at_epoch_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LoginResult {
    user: DesktopUser,
    session_persisted: bool,
    persistence_warning: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UploadResult {
    job: UploadJob,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UploadJob {
    upload_id: String,
    status: String,
    error_message: Option<String>,
    meeting_guild_id: Option<String>,
    segment_count: Option<u32>,
    uploaded_segment_count: Option<u32>,
    processed_segment_count: Option<u32>,
    #[serde(rename = "channelIdTimestamp", alias = "channelId_timestamp")]
    channel_id_timestamp: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordingSessionResponse {
    upload_id: String,
}

#[derive(Deserialize)]
struct SignedUploadPost {
    url: String,
    fields: HashMap<String, String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingSessionRequest {
    sources: Vec<RecordingSessionSourceRequest>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingSessionSourceRequest {
    source_id: String,
    kind: String,
    label: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingSegmentIntentRequest {
    upload_id: String,
    source_id: String,
    sequence: u32,
    content_type: String,
    file_size: u64,
    checksum_sha256: String,
    duration_millis: u64,
    started_at: String,
    ended_at: String,
    original_file_name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordingSegmentIntentResponse {
    segment: RecordingSegmentResponse,
    upload_required: bool,
    upload_token: Option<String>,
    upload: Option<SignedUploadPost>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordingSegmentResponse {
    source_s3_key: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingSegmentCompleteRequest {
    upload_id: String,
    source_id: String,
    sequence: u32,
    key: String,
    upload_token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordingSegmentCompleteResponse {
    segment: RecordingSegmentResponse,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingSubmitRequest {
    upload_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    tags: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UploadJobResponse {
    job: UploadJob,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RetainedRecordingSource {
    source_id: String,
    kind: String,
    label: String,
    file_size: u64,
    segment_count: usize,
    uploaded_segment_count: usize,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RetainedRecordingSegment {
    source_id: String,
    sequence: u32,
    content_type: String,
    file_name: String,
    file_size: u64,
    checksum_sha256: String,
    duration_millis: u64,
    started_at: String,
    ended_at: String,
    status: String,
    source_s3_key: Option<String>,
    error_message: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RetainedRecordingSourceManifest {
    source_id: String,
    kind: String,
    label: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RetainedRecordingSourceV1 {
    source_id: String,
    kind: String,
    label: String,
    content_type: String,
    file_name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RetainedRecordingManifestV1 {
    recording_id: String,
    started_at: String,
    stopped_at: String,
    retained_at: String,
    title: Option<String>,
    tags: Vec<String>,
    status: String,
    error_message: Option<String>,
    sources: Vec<RetainedRecordingSourceV1>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RetainedRecordingManifest {
    version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    account_marker: Option<String>,
    recording_id: String,
    started_at: String,
    stopped_at: String,
    retained_at: String,
    title: Option<String>,
    tags: Vec<String>,
    #[serde(default)]
    upload_id: Option<String>,
    status: String,
    error_message: Option<String>,
    sources: Vec<RetainedRecordingSourceManifest>,
    #[serde(default)]
    segments: Vec<RetainedRecordingSegment>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct RetainedRecording {
    recording_id: String,
    confirm_destination: bool,
    started_at: String,
    stopped_at: String,
    retained_at: String,
    title: Option<String>,
    tags: Vec<String>,
    status: String,
    error_message: Option<String>,
    local_path: String,
    sources: Vec<RetainedRecordingSource>,
}

#[derive(Deserialize)]
struct ApiErrorBody {
    error: Option<String>,
    message: Option<String>,
    error_description: Option<String>,
}

#[derive(Serialize)]
struct TokenRequest<'a> {
    grant_type: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    redirect_uri: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code_verifier: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    refresh_token: Option<&'a str>,
}

#[derive(Serialize)]
struct RevokeRequest<'a> {
    token: &'a str,
}

struct SegmentUploadFile {
    source_id: String,
    sequence: u32,
    path: PathBuf,
    file_size: u64,
    checksum_sha256: String,
    duration_millis: u64,
    started_at: String,
    ended_at: String,
    content_type: String,
    file_name: String,
}

#[tauri::command]
fn get_session(
    api_base_url: String,
    state: State<'_, AppState>,
) -> Result<Option<DesktopUser>, String> {
    // Restoring the window ends any browser request started by its previous renderer.
    state.approvals.finish(None)?;
    let api_base_url = normalize_api_base_url(&api_base_url)?;
    let session = get_cached_or_stored_session(&api_base_url, &state)?;
    Ok(session.map(|session| session.user))
}

#[tauri::command]
async fn login(
    app: tauri::AppHandle,
    request_id: String,
    api_base_url: String,
    consent: Option<studio::Consent>,
    state: State<'_, AppState>,
) -> Result<LoginResult, String> {
    let api_base_url = normalize_api_base_url(&api_base_url)?;
    let scopes = match consent.as_ref() {
        Some(permission) => permission.scopes(
            state.session.lock().map_err(lock_error)?.as_ref(),
            &api_base_url,
        )?,
        None => DESKTOP_SCOPES.to_string(),
    };
    let (session, _refresh) = state
        .approvals
        .run(request_id, async {
            let session = browser_login::connect(&app, &api_base_url, &scopes).await?;
            let guard = state.session_refresh.lock().await;
            Ok((session, guard))
        })
        .await?;
    if let Some(permission) = consent {
        let current = state.session.lock().map_err(lock_error)?;
        permission.verify(current.as_ref(), &session)?;
    }
    let persistence_warning = persist_session(&session).err();
    set_cached_session(&state, Some(session.clone()))?;
    Ok(LoginResult {
        user: session.user,
        session_persisted: persistence_warning.is_none(),
        persistence_warning,
    })
}

#[tauri::command]
fn cancel_login(request_id: String, state: State<'_, AppState>) -> Result<(), String> {
    state.approvals.finish(Some(&request_id))?;
    Ok(())
}

#[tauri::command]
async fn logout(api_base_url: String, state: State<'_, AppState>) -> Result<(), String> {
    state.approvals.finish(None)?;
    let api_base_url = normalize_api_base_url(&api_base_url)?;
    let _refresh = state.session_refresh.lock().await;
    if let Some(session) = get_cached_or_stored_session(&api_base_url, &state)? {
        let client = desktop_client()?;
        let _ = post_json::<_, serde_json::Value>(
            &client,
            &format!("{api_base_url}/api/desktop/auth/revoke"),
            &RevokeRequest {
                token: &session.refresh_token,
            },
        )
        .await;
    }
    clear_stored_session();
    set_cached_session(&state, None)
}

#[tauri::command]
fn list_audio_devices() -> Result<Vec<AudioDevice>, String> {
    audio::list_audio_devices()
}

#[tauri::command]
fn get_recording_status(state: State<'_, AppState>) -> Result<RecordingStatus, String> {
    studio::recording_status(&state)
}

#[tauri::command]
async fn start_recording(
    api_base_url: String,
    user_id: String,
    title: Option<String>,
    tags: Vec<String>,
    mic_device_id: Option<String>,
    output_device_id: Option<String>,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<RecordingStatus, String> {
    let _work = state.reserve_recording_work()?;
    let api_base_url = normalize_api_base_url(&api_base_url)?;
    let details = RecordingDetails::new(title, tags)?;
    let mut recording = state.recording.lock().map_err(lock_error)?;
    if recording.is_some() {
        return Err("A recording is already in progress.".to_string());
    }

    *state.playback.lock().map_err(lock_error)? = None;
    let upload_session =
        get_cached_or_stored_session(&api_base_url, &state)?.ok_or("Sign in before recording.")?;
    let account = RecordingAccount::from_session(&upload_session);
    account.check_view(&api_base_url, &user_id)?;
    let directory = recording_directory()?;
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let recording_id = recording_id_from_directory(&directory)?;
    let started_at = now_iso();
    let sources = vec![
        RecordingSourceDefinition {
            source_id: "owner_mic".to_string(),
            kind: "owner_mic".to_string(),
            label: "Me".to_string(),
        },
        RecordingSourceDefinition {
            source_id: "system_output".to_string(),
            kind: "system_output".to_string(),
            label: "System/Other".to_string(),
        },
    ];
    let mut draft = create_active_recording_manifest(
        &recording_id,
        &started_at,
        details.title.clone(),
        details.tags.clone(),
        &sources,
    );
    draft.account_marker = Some(account.marker(&recording_id));
    let manifest = Arc::new(Mutex::new(draft));
    write_shared_recording_manifest(&directory, &manifest)?;
    let (segment_tx, segment_rx) = async_mpsc::unbounded_channel();
    let upload_task = spawn_segment_upload_worker(
        app.clone(),
        api_base_url.clone(),
        directory.clone(),
        Arc::clone(&manifest),
        segment_rx,
        Some(upload_session),
    );
    let captions = captions::Controller::new();
    let mic = match start_source_capture(
        "owner_mic",
        "owner_mic",
        "Me",
        CaptureDirection::Input,
        captions.mic(),
        mic_device_id.clone(),
        &directory,
        &app,
        segment_tx.clone(),
    ) {
        Ok(mic) => mic,
        Err(error) => {
            upload_task.abort();
            return Err(error);
        }
    };
    let system = match start_source_capture(
        "system_output",
        "system_output",
        "System/Other",
        CaptureDirection::Output,
        captions.system(),
        output_device_id.clone(),
        &directory,
        &app,
        segment_tx.clone(),
    ) {
        Ok(system) => system,
        Err(error) => {
            let _ = mic.capture.stop();
            let _ = mic.signal_relay.join();
            let _ = mic.segment_relay.join();
            upload_task.abort();
            return Err(error);
        }
    };

    state.remember_upload(None);
    *recording = Some(ActiveRecording {
        captions,
        started_at: started_at.clone(),
        mic_device_id,
        output_device_id,
        directory,
        manifest,
        segment_tx,
        upload_task,
        sources: vec![mic, system],
    });

    Ok(RecordingStatus {
        is_recording: true,
        started_at: Some(started_at),
        details: Some(details),
        ..RecordingStatus::default()
    })
}

#[tauri::command]
async fn stop_and_upload_recording(
    api_base_url: String,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<UploadResult, String> {
    let _work = state.reserve_submission().await?;
    let api_base_url = normalize_api_base_url(&api_base_url)?;
    let active = {
        let mut recording = state.recording.lock().map_err(lock_error)?;
        recording
            .take()
            .ok_or_else(|| "No recording is in progress.".to_string())?
    };
    drop(active.captions);
    let directory = active.directory.clone();
    let manifest = Arc::clone(&active.manifest);
    let upload_task = active.upload_task;
    stop_recording_sources(active.sources)?;
    drop(active.segment_tx);
    let _ = app.emit("recording-sources-stopped", active.started_at);
    upload_task
        .await
        .map_err(|error| format!("Recording upload worker failed: {error}"))?;
    update_manifest_after_stop(&directory, &manifest)?;
    finish_recording_upload(&api_base_url, &state, &directory, &manifest, None).await
}

async fn finish_recording_upload(
    api_base_url: &str,
    state: &State<'_, AppState>,
    directory: &Path,
    manifest: &SharedRecordingManifest,
    expected_user: Option<&str>,
) -> Result<UploadResult, String> {
    match submit_recording_manifest(api_base_url, state, directory, manifest, expected_user).await {
        Ok(job) => {
            state.remember_upload(Some(&job));
            if recording_checkpoint::has_unrecovered_audio(directory)
                || fs::remove_dir_all(directory).is_err()
            {
                // Keep the receipt even if clearing the local files was interrupted.
                if let Ok(mut saved) = manifest.lock() {
                    saved.status = RETAINED_RECORDING_STATUS_UPLOADED_CLEANUP_FAILED.into();
                    saved.error_message = Some(CONFIRMED_UPLOAD.into());
                    if write_retained_recording_manifest_file(directory, &saved).is_err() {
                        eprintln!("Could not update local recording cleanup status.");
                    }
                }
            }
            Ok(UploadResult { job })
        }
        Err(error) => {
            let message = error.to_string();
            mark_recording_manifest_failed(directory, manifest, &message)?;
            Err(retained_upload_error_message(manifest, &message))
        }
    }
}

#[tauri::command]
fn list_retained_recordings(
    api_base_url: String,
    user_id: String,
    state: State<'_, AppState>,
) -> Result<retained_files::Inventory, String> {
    let account = RecordingAccount::for_view(&state, &api_base_url, &user_id)?;
    let _work = state.reserve_recording_work()?;
    let active_directory = state
        .recording
        .lock()
        .map_err(lock_error)?
        .as_ref()
        .map(|r| r.directory.clone());
    retained_files::list(
        &recording_base_directory()?,
        active_directory.as_deref(),
        &account,
    )
}

#[tauri::command]
async fn retry_retained_recording(
    api_base_url: String,
    user_id: String,
    confirm_destination: bool,
    recording_id: String,
    state: State<'_, AppState>,
) -> Result<UploadResult, String> {
    let _work = state.reserve_submission().await?;
    let api_base_url = normalize_api_base_url(&api_base_url)?;
    let directory = retained_recording_directory(&recording_id)?;
    let account = RecordingAccount::for_view(&state, &api_base_url, &user_id)?;
    let manifest = retained_files::for_action(&directory, &account)?;
    account.check_retry(&manifest, confirm_destination)?;
    if manifest.status == RETAINED_RECORDING_STATUS_PAUSED {
        return Err(PAUSED_DRAFT_MESSAGE.to_string());
    }
    if manifest.status != RETAINED_RECORDING_STATUS_FAILED_UPLOAD {
        return Err(
            "This saved recording is no longer retryable. Open the folder or delete it."
                .to_string(),
        );
    }
    state.remember_upload(None);
    let shared_manifest = Arc::new(Mutex::new(manifest));
    finish_recording_upload(
        &api_base_url,
        &state,
        &directory,
        &shared_manifest,
        Some(&user_id),
    )
    .await
}

#[tauri::command]
fn open_retained_recording(
    recording_id: String,
    api_base_url: String,
    user_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let account = RecordingAccount::for_view(&state, &api_base_url, &user_id)?;
    let directory = retained_recording_directory(&recording_id)?;
    if !directory.exists() {
        return Err("Retained recording was not found.".to_string());
    }
    if let Ok(manifest) = read_retained_recording_manifest(&directory) {
        account.check(&manifest)?;
    }
    open::that(directory).map_err(|error| error.to_string())
}

#[tauri::command]
fn delete_retained_recording(
    recording_id: String,
    api_base_url: String,
    user_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _work = state.reserve_recording_work()?;
    let directory = retained_recording_directory(&recording_id)?;
    if state
        .recording
        .lock()
        .map_err(lock_error)?
        .as_ref()
        .is_some_and(|r| r.directory == directory)
    {
        return Err("Cannot delete an active recording.".to_string());
    }
    if !directory.exists() {
        return Ok(());
    }
    let account = RecordingAccount::for_view(&state, &api_base_url, &user_id)?;
    retained_files::for_action(&directory, &account)?;
    fs::remove_dir_all(directory).map_err(|error| error.to_string())
}

#[tauri::command]
async fn get_upload_status(
    api_base_url: String,
    upload_id: String,
    state: State<'_, AppState>,
) -> Result<UploadResult, String> {
    let api_base_url = normalize_api_base_url(&api_base_url)?;
    let client = desktop_client()?;
    let access_token = access_token_for(&api_base_url, &state, &client).await?;
    let response = get_json_auth::<UploadJobResponse>(
        &client,
        &format!("{api_base_url}/api/desktop/recordings/{upload_id}"),
        &access_token,
    )
    .await?;
    state.refresh_upload(&upload_id, &response.job);
    Ok(UploadResult { job: response.job })
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let url = Url::parse(&url).map_err(|error| error.to_string())?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("Only http and https URLs can be opened.".to_string());
    }
    open::that(url.as_str()).map_err(|error| error.to_string())
}

#[tauri::command]
fn start_window_drag(window: tauri::Window) -> Result<(), String> {
    window.start_dragging().map_err(|error| error.to_string())
}

#[tauri::command]
fn minimize_window(window: tauri::Window) -> Result<(), String> {
    window.minimize().map_err(|error| error.to_string())
}

#[tauri::command]
fn toggle_maximize_window(window: tauri::Window) -> Result<(), String> {
    if window.is_maximized().map_err(|error| error.to_string())? {
        window.unmaximize().map_err(|error| error.to_string())
    } else {
        window.maximize().map_err(|error| error.to_string())
    }
}

#[tauri::command]
fn close_window(window: tauri::Window) -> Result<(), String> {
    window.close().map_err(|error| error.to_string())
}

fn main() {
    let context = tauri::generate_context!();
    #[cfg(all(windows, feature = "test-hooks"))]
    let context = {
        let mut context = context;
        // Elevated WebView2 150+ ignores driver env vars; pass them through its API in test builds.
        for window in &mut context.config_mut().app.windows {
            window.additional_browser_args =
                std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").ok();
            window.data_directory =
                std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").map(PathBuf::from);
        }
        context
    };
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = if context.config().plugins.0.contains_key("updater") {
        builder
            .plugin(tauri_plugin_single_instance::init(|app, _, _| {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }))
            .plugin(tauri_plugin_updater::Builder::new().build())
    } else {
        builder
    };
    builder
        .register_asynchronous_uri_scheme_protocol("chronote-audio", playback::handle)
        .manage(initial_app_state())
        .on_page_load(|webview, payload| {
            // Reloading the main document bypasses React's unmount cleanup.
            if webview.label() == "main"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                if let Ok(mut current) = webview.state::<AppState>().playback.lock() {
                    *current = None;
                }
            }
        })
        .on_window_event(studio::guard_close)
        .invoke_handler(tauri::generate_handler![
            get_session,
            login,
            cancel_login,
            logout,
            list_audio_devices,
            get_recording_status,
            start_recording,
            recording_details::save_recording_details,
            stop_and_upload_recording,
            list_retained_recordings,
            retry_retained_recording,
            open_retained_recording,
            delete_retained_recording,
            get_upload_status,
            meeting_export::save_meeting_copy,
            media_import::choose_media_file,
            media_import::clear_media_file,
            media_import::import_media_file,
            playback::open_recording_audio,
            playback::close_recording_audio,
            studio::read_desktop_meetings,
            studio::desktop_action,
            studio::edit_personal_meeting,
            studio::get_recording_progress,
            captions::local_captions,
            studio::set_compact_window,
            studio::pin_compact_window,
            open_external_url,
            start_window_drag,
            minimize_window,
            toggle_maximize_window,
            close_window,
            #[cfg(windows)]
            desktop_update::desktop_updates_enabled,
            #[cfg(windows)]
            desktop_update::check_desktop_update,
            #[cfg(windows)]
            desktop_update::install_desktop_update,
        ])
        .run(context)
        .expect("error while running Chronote Desktop");
}

fn initial_app_state() -> AppState {
    let state = AppState::default();
    #[cfg(feature = "test-hooks")]
    if let Some(session) = test_session_from_env() {
        if let Ok(mut cached_session) = state.session.lock() {
            *cached_session = Some(session);
        }
    }
    state
}

#[cfg(feature = "test-hooks")]
fn test_session_from_env() -> Option<DesktopSession> {
    if std::env::var("CHRONOTE_DESKTOP_TEST_SESSION")
        .ok()?
        .as_str()
        != "1"
    {
        return None;
    }
    let api_base_url = std::env::var("CHRONOTE_DESKTOP_TEST_API_BASE_URL")
        .or_else(|_| std::env::var("VITE_DESKTOP_API_BASE_URL"))
        .ok()
        .and_then(|value| normalize_api_base_url(&value).ok())?;
    let access_token = std::env::var("CHRONOTE_DESKTOP_TEST_ACCESS_TOKEN")
        .unwrap_or_else(|_| "chronote-desktop-smoke-access-token".to_string());
    let refresh_token = std::env::var("CHRONOTE_DESKTOP_TEST_REFRESH_TOKEN")
        .unwrap_or_else(|_| "chronote-desktop-smoke-refresh-token".to_string());
    let user_id = std::env::var("CHRONOTE_DESKTOP_TEST_USER_ID")
        .unwrap_or_else(|_| "desktop-smoke-user".to_string());
    let username = std::env::var("CHRONOTE_DESKTOP_TEST_USERNAME")
        .unwrap_or_else(|_| "Desktop Smoke Tester".to_string());

    Some(DesktopSession {
        api_base_url,
        access_token,
        refresh_token,
        expires_at: now_epoch_seconds() + 3_600,
        user: DesktopUser {
            id: user_id,
            username,
            avatar: None,
            scopes: {
                let mut scopes = DESKTOP_SCOPES
                    .split_whitespace()
                    .map(str::to_owned)
                    .collect::<Vec<String>>();
                if std::env::var("CHRONOTE_DESKTOP_TEST_PLAYBACK").as_deref() == Ok("1") {
                    scopes.push("audio:read".into());
                }
                #[cfg(all(debug_assertions, feature = "synthetic-audio"))]
                if std::env::var("CHRONOTE_DESKTOP_TEST_EDIT").as_deref() == Ok("1") {
                    scopes.push("personal_meetings:write".into());
                }
                scopes
            },
        },
    })
}

async fn refresh_session(
    api_base_url: &str,
    client: &reqwest::Client,
    refresh_token: &str,
) -> Result<DesktopSession, String> {
    let token_response = post_json(
        client,
        &format!("{api_base_url}/api/desktop/auth/token"),
        &TokenRequest {
            grant_type: "refresh_token",
            code: None,
            redirect_uri: None,
            code_verifier: None,
            refresh_token: Some(refresh_token),
        },
    )
    .await?;
    Ok(session_from_token_response(api_base_url, token_response))
}

fn session_from_token_response(api_base_url: &str, response: TokenResponse) -> DesktopSession {
    DesktopSession {
        api_base_url: api_base_url.to_string(),
        access_token: response.access_token,
        refresh_token: response.refresh_token,
        expires_at: now_epoch_seconds() + response.expires_in,
        user: DesktopUser {
            id: response.user.id,
            username: response.user.username,
            avatar: response.user.avatar,
            scopes: response
                .scope
                .split_whitespace()
                .map(ToString::to_string)
                .collect(),
        },
    }
}

async fn access_token_for(
    api_base_url: &str,
    state: &State<'_, AppState>,
    client: &reqwest::Client,
) -> Result<String, String> {
    Ok(current_session(api_base_url, state, client, None)
        .await?
        .access_token)
}

// The recorder, status poller and library can all see an expired token at once.
// Re-read under the lock so only one of them spends the rotating refresh token.
async fn current_session(
    api_base_url: &str,
    state: &State<'_, AppState>,
    client: &reqwest::Client,
    expected_user: Option<&str>,
) -> Result<DesktopSession, String> {
    let _refresh = state.session_refresh.lock().await;
    let session = get_cached_or_stored_session(api_base_url, state)?
        .ok_or_else(|| "Sign in before continuing.".to_string())?;
    if expected_user.is_some_and(|id| id != session.user.id) {
        return Err("invalid_token".to_string());
    }
    if session.expires_at > now_epoch_seconds() + TOKEN_REFRESH_SKEW_SECONDS {
        return Ok(session);
    }
    let refreshed = refresh_session(api_base_url, client, &session.refresh_token).await?;
    if refreshed.user.id != session.user.id {
        return Err("invalid_token".to_string());
    }
    let _ = persist_session(&refreshed);
    set_cached_session(state, Some(refreshed.clone()))?;
    Ok(refreshed)
}

fn desktop_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|error| error.to_string())
}

async fn access_token_for_stored_session(
    api_base_url: &str,
    client: &reqwest::Client,
) -> Result<String, String> {
    let session = load_stored_session()?
        .filter(|session| session.api_base_url == api_base_url)
        .ok_or_else(|| "Sign in before uploading recordings.".to_string())?;
    if session.expires_at > now_epoch_seconds() + TOKEN_REFRESH_SKEW_SECONDS {
        return Ok(session.access_token);
    }
    let refreshed = refresh_session(api_base_url, client, &session.refresh_token).await?;
    let _ = persist_session(&refreshed);
    Ok(refreshed.access_token)
}

async fn access_token_for_session_snapshot(
    api_base_url: &str,
    client: &reqwest::Client,
    app: &tauri::AppHandle,
    session: &mut Option<DesktopSession>,
) -> Result<String, String> {
    if session
        .as_ref()
        .is_some_and(|session| session.api_base_url != api_base_url)
    {
        *session = None;
    }
    if session.is_none() {
        *session = load_stored_session()?.filter(|session| session.api_base_url == api_base_url);
    }
    let current = session
        .clone()
        .ok_or_else(|| "Sign in before uploading recordings.".to_string())?;
    if current.expires_at > now_epoch_seconds() + TOKEN_REFRESH_SKEW_SECONDS {
        return Ok(current.access_token);
    }
    let state = app.state::<AppState>();
    let refreshed = current_session(api_base_url, &state, client, Some(&current.user.id)).await?;
    *session = Some(refreshed.clone());
    Ok(refreshed.access_token)
}

// A request error can include the full storage or API address.
fn request_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "Chronote took too long to respond. Try again in a moment.".to_string()
    } else {
        "Could not reach Chronote. Check your connection.".to_string()
    }
}

async fn post_json<B: Serialize, T: DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
    body: &B,
) -> Result<T, String> {
    let response = client
        .post(url)
        .json(body)
        .send()
        .await
        .map_err(request_error)?;
    parse_api_response(response).await
}

async fn get_json_auth<T: DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
    access_token: &str,
) -> Result<T, String> {
    let response = client
        .get(url)
        .bearer_auth(access_token)
        .send()
        .await
        .map_err(request_error)?;
    parse_api_response(response).await
}

async fn parse_api_response<T: DeserializeOwned>(response: reqwest::Response) -> Result<T, String> {
    let status = response.status();
    let text = response.text().await.map_err(request_error)?;
    if status.is_success() {
        return serde_json::from_str(&text).map_err(|error| error.to_string());
    }
    if let Ok(error) = serde_json::from_str::<ApiErrorBody>(&text) {
        return Err(error
            .message
            .or(error.error_description)
            .or(error.error)
            .unwrap_or_else(|| format!("Chronote API returned HTTP {status}.")));
    }
    Err(format!("Chronote API returned HTTP {status}."))
}

fn spawn_segment_upload_worker(
    app: tauri::AppHandle,
    api_base_url: String,
    directory: PathBuf,
    manifest: SharedRecordingManifest,
    mut segment_rx: async_mpsc::UnboundedReceiver<SealedSegmentEvent>,
    mut session: Option<DesktopSession>,
) -> tauri::async_runtime::JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        while let Some(event) = segment_rx.recv().await {
            let upload_file = match segment_upload_file_from_event(&directory, event).await {
                Ok(upload_file) => upload_file,
                Err(error) => {
                    eprintln!("Failed to read sealed recording segment: {error}");
                    continue;
                }
            };
            match record_segment_sealed(&directory, &manifest, &upload_file) {
                Ok(()) => {}
                Err(error) => {
                    eprintln!("Failed to update recording manifest: {error}");
                    continue;
                }
            }
            if let Err(error) = upload_segment_file(
                Some(&app),
                &api_base_url,
                &directory,
                &manifest,
                &upload_file,
                None,
                Some(&mut session),
            )
            .await
            {
                let _ =
                    mark_segment_failed(&directory, &manifest, &upload_file, &error.to_string());
            }
        }
    })
}

fn create_active_recording_manifest(
    recording_id: &str,
    started_at: &str,
    title: Option<String>,
    tags: Vec<String>,
    sources: &[RecordingSourceDefinition],
) -> RetainedRecordingManifest {
    RetainedRecordingManifest {
        version: RETAINED_RECORDING_MANIFEST_VERSION,
        account_marker: None,
        recording_id: recording_id.to_string(),
        started_at: started_at.to_string(),
        stopped_at: started_at.to_string(),
        retained_at: started_at.to_string(),
        title,
        tags,
        upload_id: None,
        status: RETAINED_RECORDING_STATUS_RECORDING.to_string(),
        error_message: None,
        sources: sources
            .iter()
            .map(|source| RetainedRecordingSourceManifest {
                source_id: source.source_id.clone(),
                kind: source.kind.clone(),
                label: source.label.clone(),
            })
            .collect(),
        segments: Vec::new(),
    }
}

fn update_manifest_after_stop(
    directory: &Path,
    manifest: &SharedRecordingManifest,
) -> Result<(), String> {
    {
        let mut manifest = manifest.lock().map_err(lock_error)?;
        manifest.stopped_at = now_iso();
        manifest.retained_at = manifest.stopped_at.clone();
        if manifest.status != RETAINED_RECORDING_STATUS_PAUSED {
            manifest.status = RETAINED_RECORDING_STATUS_PENDING_UPLOAD.to_string();
        }
    }
    write_shared_recording_manifest(directory, manifest)
}

fn retained_upload_error_message(manifest: &SharedRecordingManifest, error: &str) -> String {
    if manifest
        .lock()
        .is_ok_and(|manifest| manifest.status == RETAINED_RECORDING_STATUS_PAUSED)
    {
        return format!("{error} Recording is still saved locally.");
    }
    format!("{error} Your recording is saved on this computer.")
}

fn mark_recording_manifest_failed(
    directory: &Path,
    manifest: &SharedRecordingManifest,
    error_message: &str,
) -> Result<(), String> {
    {
        let mut manifest = manifest.lock().map_err(lock_error)?;
        manifest.retained_at = now_iso();
        if manifest.status != RETAINED_RECORDING_STATUS_PAUSED {
            manifest.status = RETAINED_RECORDING_STATUS_FAILED_UPLOAD.to_string();
            if !interrupted_capture(&manifest) {
                manifest.error_message = Some(error_message.to_string());
            }
        }
    }
    write_shared_recording_manifest(directory, manifest)
}

fn record_segment_sealed(
    directory: &Path,
    manifest: &SharedRecordingManifest,
    segment: &SegmentUploadFile,
) -> Result<(), String> {
    {
        let mut manifest = manifest.lock().map_err(lock_error)?;
        upsert_manifest_segment(
            &mut manifest,
            RetainedRecordingSegment {
                source_id: segment.source_id.clone(),
                sequence: segment.sequence,
                content_type: segment.content_type.clone(),
                file_name: segment.file_name.clone(),
                file_size: segment.file_size,
                checksum_sha256: segment.checksum_sha256.clone(),
                duration_millis: segment.duration_millis,
                started_at: segment.started_at.clone(),
                ended_at: segment.ended_at.clone(),
                status: RECORDING_SEGMENT_STATUS_SEALED.to_string(),
                source_s3_key: None,
                error_message: None,
            },
        );
    }
    write_shared_recording_manifest(directory, manifest)
}

// Announcing at the cap is too late. By the time a segment is sealed the writer
// has already opened the next one, and the stop that follows finalises it, so
// the recording would land over the cap and be rejected as a whole.
//
// The decision can only be taken at a segment boundary, so it has to look two
// segments ahead rather than one: stop at the last boundary from which the
// segment still being written is guaranteed to fit. Reserving a single segment
// is enough only when the cadence divides the cap. It does not have to, since
// CHRONOTE_DESKTOP_SEGMENT_SECONDS can set anything, and at 61s the single
// reserve left two seconds of headroom for a stop that takes longer than that.
fn source_should_stop(sealed_millis: u64, segment_millis: u64) -> bool {
    sealed_millis.saturating_add(segment_millis.saturating_mul(2)) > RECORDING_SOURCE_MAX_MILLIS
}

fn update_segment_status(
    directory: &Path,
    manifest: &SharedRecordingManifest,
    segment: &SegmentUploadFile,
    status: &str,
    source_s3_key: Option<String>,
    error_message: Option<String>,
) -> Result<(), String> {
    {
        let mut manifest = manifest.lock().map_err(lock_error)?;
        if let Some(existing) = manifest.segments.iter_mut().find(|candidate| {
            candidate.source_id == segment.source_id && candidate.sequence == segment.sequence
        }) {
            existing.status = status.to_string();
            if source_s3_key.is_some() {
                existing.source_s3_key = source_s3_key;
            }
            existing.error_message = error_message;
        }
    }
    write_shared_recording_manifest(directory, manifest)
}

fn mark_segment_failed(
    directory: &Path,
    manifest: &SharedRecordingManifest,
    segment: &SegmentUploadFile,
    error_message: &str,
) -> Result<(), String> {
    update_segment_status(
        directory,
        manifest,
        segment,
        RECORDING_SEGMENT_STATUS_FAILED,
        None,
        Some(error_message.to_string()),
    )
}

fn upsert_manifest_segment(
    manifest: &mut RetainedRecordingManifest,
    segment: RetainedRecordingSegment,
) {
    if let Some(existing) = manifest.segments.iter_mut().find(|candidate| {
        candidate.source_id == segment.source_id && candidate.sequence == segment.sequence
    }) {
        *existing = segment;
        return;
    }
    manifest.segments.push(segment);
    manifest.segments.sort_by(|left, right| {
        (&left.source_id, left.sequence).cmp(&(&right.source_id, right.sequence))
    });
}

fn write_shared_recording_manifest(
    directory: &Path,
    manifest: &SharedRecordingManifest,
) -> Result<(), String> {
    let manifest = manifest.lock().map_err(lock_error)?;
    write_retained_recording_manifest_file(directory, &manifest)
}

async fn segment_upload_file_from_event(
    directory: &Path,
    event: SealedSegmentEvent,
) -> Result<SegmentUploadFile, String> {
    let file_name = relative_recording_file_name(directory, &event.path)?;
    let file_size = fs::metadata(&event.path)
        .map_err(|error| error.to_string())?
        .len();
    if file_size <= WAV_HEADER_BYTES {
        return Err("Recorded segment was empty.".to_string());
    }
    let checksum_path = event.path.clone();
    let checksum_sha256 = tokio::task::spawn_blocking(move || sha256_file(&checksum_path))
        .await
        .map_err(|error| error.to_string())??;
    Ok(SegmentUploadFile {
        source_id: event.source_id.clone(),
        sequence: event.segment.sequence,
        path: event.path.clone(),
        file_size,
        checksum_sha256,
        duration_millis: event.segment.duration_millis,
        started_at: epoch_millis_to_iso(event.segment.started_at_epoch_ms),
        ended_at: epoch_millis_to_iso(event.segment.ended_at_epoch_ms),
        content_type: "audio/wav".to_string(),
        file_name,
    })
}

fn segment_upload_file_from_manifest(
    directory: &Path,
    segment: &RetainedRecordingSegment,
) -> Result<SegmentUploadFile, String> {
    let path = retained_source_path(directory, &segment.file_name)?;
    let metadata = fs::metadata(&path).map_err(|error| error.to_string())?;
    if metadata.len() != segment.file_size {
        return Err(format!(
            "Saved recording segment {} #{} size changed.",
            segment.source_id, segment.sequence
        ));
    }
    Ok(SegmentUploadFile {
        source_id: segment.source_id.clone(),
        sequence: segment.sequence,
        path,
        file_size: segment.file_size,
        checksum_sha256: segment.checksum_sha256.clone(),
        duration_millis: segment.duration_millis,
        started_at: segment.started_at.clone(),
        ended_at: segment.ended_at.clone(),
        content_type: segment.content_type.clone(),
        file_name: segment.file_name.clone(),
    })
}

fn relative_recording_file_name(directory: &Path, path: &Path) -> Result<String, String> {
    let relative = path
        .strip_prefix(directory)
        .map_err(|_| "Recording segment was outside the recording directory.".to_string())?;
    let parts = relative
        .components()
        .map(|component| match component {
            std::path::Component::Normal(value) => value
                .to_str()
                .map(ToString::to_string)
                .ok_or_else(|| "Recording segment path was not valid UTF-8.".to_string()),
            _ => Err("Recording segment path is invalid.".to_string()),
        })
        .collect::<Result<Vec<_>, _>>()?;
    if parts.is_empty() {
        return Err("Recording segment file name could not be resolved.".to_string());
    }
    Ok(parts.join("/"))
}

fn epoch_millis_to_iso(value: u64) -> String {
    Utc.timestamp_millis_opt(value.min(i64::MAX as u64) as i64)
        .single()
        .unwrap_or_else(Utc::now)
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn start_source_capture(
    source_id: &str,
    kind: &str,
    label: &str,
    direction: CaptureDirection,
    captions: captions::Tap,
    device_id: Option<String>,
    directory: &Path,
    app: &tauri::AppHandle,
    segment_tx: async_mpsc::UnboundedSender<SealedSegmentEvent>,
) -> Result<RecordingSourceHandle, String> {
    let path = directory.join("segments").join(source_id);
    let (signal_tx, signal_rx) = mpsc::channel();
    let (capture_segment_tx, capture_segment_rx) = mpsc::channel();
    let signal_relay = spawn_signal_relay(app, source_id, kind, label, signal_rx)?;
    let segment_relay = spawn_segment_relay(app, source_id, segment_tx, capture_segment_rx)?;
    let capture = match audio::start_capture(
        direction,
        device_id,
        path.clone(),
        source_id.to_string(),
        recording_segment_duration(),
        audio::CaptureOutputs {
            signals: signal_tx,
            segments: capture_segment_tx,
            captions,
        },
    ) {
        Ok(capture) => capture,
        Err(error) => {
            let _ = signal_relay.join();
            let _ = segment_relay.join();
            return Err(error);
        }
    };
    Ok(RecordingSourceHandle {
        capture,
        signal_relay,
        segment_relay,
    })
}

fn spawn_signal_relay(
    app: &tauri::AppHandle,
    source_id: &str,
    kind: &str,
    label: &str,
    signal_rx: mpsc::Receiver<CaptureSignalLevel>,
) -> Result<JoinHandle<()>, String> {
    let app = app.clone();
    let source_id = source_id.to_string();
    let kind = kind.to_string();
    let label = label.to_string();
    thread::Builder::new()
        .name(format!("chronote-{source_id}-signal-relay"))
        .spawn(move || {
            for signal in signal_rx {
                let _ = app.emit(
                    RECORDING_SOURCE_SIGNAL_EVENT,
                    RecordingSourceSignal {
                        source_id: source_id.clone(),
                        kind: kind.clone(),
                        label: label.clone(),
                        peak_level: signal.peak_level,
                        rms_level: signal.rms_level,
                        sample_count: signal.sample_count,
                        updated_at_epoch_ms: signal.updated_at_epoch_ms,
                    },
                );
            }
        })
        .map_err(|error| error.to_string())
}

// The limit is accounted here rather than in the upload worker. That worker
// awaits each upload before taking the next sealed segment, so on a slow or
// dropped connection its view of how much has been recorded falls arbitrarily
// far behind capture, and the stop would arrive after the source was already
// over the cap. This relay sees every segment the moment it seals, and each
// relay owns exactly one source, so a local running total is that source's.
fn spawn_segment_relay(
    app: &tauri::AppHandle,
    source_id: &str,
    segment_tx: async_mpsc::UnboundedSender<SealedSegmentEvent>,
    segment_rx: mpsc::Receiver<CaptureSegment>,
) -> Result<JoinHandle<()>, String> {
    let source_id = source_id.to_string();
    let app = app.clone();
    let segment_millis = recording_segment_duration_millis();
    thread::Builder::new()
        .name(format!("chronote-{source_id}-segment-relay"))
        .spawn(move || {
            let mut sealed_millis: u64 = 0;
            let mut announced = false;
            for segment in segment_rx {
                sealed_millis = sealed_millis.saturating_add(segment.duration_millis);
                let _ = segment_tx.send(SealedSegmentEvent {
                    source_id: source_id.clone(),
                    path: segment.path.clone(),
                    segment,
                });
                if !announced && source_should_stop(sealed_millis, segment_millis) {
                    announced = true;
                    let _ = app.emit(
                        RECORDING_LIMIT_REACHED_EVENT,
                        RecordingLimitReached {
                            source_id: source_id.clone(),
                            limit_millis: RECORDING_SOURCE_MAX_MILLIS,
                        },
                    );
                }
            }
        })
        .map_err(|error| error.to_string())
}

fn stop_recording_sources(sources: Vec<RecordingSourceHandle>) -> Result<(), String> {
    let mut first_error: Option<String> = None;
    for source in sources {
        if let Err(error) = source.capture.stop() {
            first_error.get_or_insert(error);
        }
        if let Err(error) = source
            .signal_relay
            .join()
            .map_err(|_| "Recording signal relay thread panicked.".to_string())
        {
            first_error.get_or_insert(error);
        }
        if let Err(error) = source
            .segment_relay
            .join()
            .map_err(|_| "Recording segment relay thread panicked.".to_string())
        {
            first_error.get_or_insert(error);
        }
    }
    first_error.map_or(Ok(()), Err)
}

fn recording_segment_duration_millis() -> u64 {
    recording_segment_duration().as_millis() as u64
}

fn recording_segment_duration() -> Duration {
    let seconds = std::env::var("CHRONOTE_DESKTOP_SEGMENT_SECONDS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(RECORDING_SEGMENT_SECONDS);
    Duration::from_secs(seconds)
}

fn get_cached_or_stored_session(
    api_base_url: &str,
    state: &State<'_, AppState>,
) -> Result<Option<DesktopSession>, String> {
    if let Some(session) = state.session.lock().map_err(lock_error)?.clone() {
        if session.api_base_url == api_base_url {
            return Ok(Some(session));
        }
    }
    let stored = load_stored_session()?;
    let matching = stored.filter(|session| session.api_base_url == api_base_url);
    if let Some(session) = matching.clone() {
        set_cached_session(state, Some(session))?;
    } else {
        set_cached_session(state, None)?;
    }
    Ok(matching)
}

fn set_cached_session(state: &AppState, session: Option<DesktopSession>) -> Result<(), String> {
    let mut current = state.session.lock().map_err(lock_error)?;
    let identity = |s: &DesktopSession| (s.api_base_url.clone(), s.user.id.clone());
    let changed = current.as_ref().map(identity) != session.as_ref().map(identity);
    if changed || !session.as_ref().is_some_and(playback::allowed) {
        *state.playback.lock().map_err(lock_error)? = None;
    }
    if changed {
        state.remember_upload(None);
        *state.media.lock().map_err(lock_error)? = None;
    }
    *current = session;
    Ok(())
}

#[cfg(not(feature = "test-hooks"))]
fn session_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT).map_err(|error| error.to_string())
}

fn load_stored_session() -> Result<Option<DesktopSession>, String> {
    let entry = session_entry()?;
    match entry.get_password() {
        Ok(value) => serde_json::from_str(&value)
            .map(Some)
            .map_err(|error| error.to_string()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

fn store_session(session: &DesktopSession) -> Result<(), String> {
    let entry = session_entry()?;
    entry
        .set_password(&serde_json::to_string(session).map_err(|error| error.to_string())?)
        .map_err(|error| error.to_string())
}

fn persist_session(session: &DesktopSession) -> Result<(), String> {
    store_session(session)?;
    match load_stored_session()? {
        Some(stored)
            if stored.api_base_url == session.api_base_url
                && stored.refresh_token == session.refresh_token
                && stored.user.id == session.user.id =>
        {
            Ok(())
        }
        Some(_) => Err("Credential store returned a different Chronote session.".to_string()),
        None => Err("Credential store did not return the saved Chronote session.".to_string()),
    }
}

fn clear_stored_session() {
    if let Ok(entry) = session_entry() {
        let _ = entry.delete_credential();
    }
}

fn normalize_api_base_url(value: &str) -> Result<String, String> {
    let value = value.trim().trim_end_matches('/');
    let url = Url::parse(value).map_err(|error| error.to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Chronote API URL must use http or https.".to_string());
    }
    Ok(value.to_string())
}

fn recording_directory() -> Result<PathBuf, String> {
    Ok(recording_base_directory()?.join(Uuid::new_v4().to_string()))
}

fn recording_base_directory() -> Result<PathBuf, String> {
    #[cfg(feature = "test-hooks")]
    if let Some(path) = std::env::var_os("CHRONOTE_DESKTOP_TEST_RECORDINGS_DIR")
        .or_else(|| option_env!("CHRONOTE_DESKTOP_TEST_RECORDINGS_DIR").map(Into::into))
    {
        return Ok(PathBuf::from(path));
    }
    let base = ProjectDirs::from("gg", "Chronote", "Chronote Desktop")
        .map(|dirs| dirs.data_local_dir().to_path_buf())
        .unwrap_or_else(|| std::env::temp_dir().join("chronote-desktop"));
    Ok(base.join("recordings"))
}

fn retained_recording_directory(recording_id: &str) -> Result<PathBuf, String> {
    let recording_uuid =
        Uuid::parse_str(recording_id).map_err(|_| "Invalid retained recording ID.".to_string())?;
    Ok(recording_base_directory()?.join(recording_uuid.to_string()))
}

fn retained_manifest_path(directory: &Path) -> PathBuf {
    directory.join(RETAINED_RECORDING_MANIFEST_FILE)
}

fn recording_id_from_directory(directory: &Path) -> Result<String, String> {
    directory
        .file_name()
        .and_then(|name| name.to_str())
        .map(ToString::to_string)
        .ok_or_else(|| "Recording directory name could not be resolved.".to_string())
}

fn write_retained_recording_manifest_file(
    directory: &Path,
    manifest: &RetainedRecordingManifest,
) -> Result<(), String> {
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let body = serde_json::to_string_pretty(manifest).map_err(|error| error.to_string())?;
    // Keep the previous manifest intact until a complete replacement is on disk.
    let pending = directory.join(format!("recording-{}.tmp", Uuid::new_v4()));
    let save = || -> std::io::Result<()> {
        let mut file = fs::File::create_new(&pending)?;
        file.write_all(body.as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&pending, retained_manifest_path(directory))
    };
    save().map_err(|error| {
        let _ = fs::remove_file(pending);
        error.to_string()
    })
}

fn read_retained_recording_manifest(directory: &Path) -> Result<RetainedRecordingManifest, String> {
    let body =
        fs::read_to_string(retained_manifest_path(directory)).map_err(|error| error.to_string())?;
    let value: serde_json::Value =
        serde_json::from_str(&body).map_err(|error| error.to_string())?;
    let folder_id = recording_id_from_directory(directory)?;
    if value.get("recordingId").and_then(serde_json::Value::as_str) != Some(folder_id.as_str()) {
        return Err("The recording details do not match this folder.".into());
    }
    if !value
        .get("status")
        .and_then(serde_json::Value::as_str)
        .is_some_and(retained_files::recognized)
    {
        return Err("This recording uses an unknown state.".into());
    }
    let version = value
        .get("version")
        .and_then(serde_json::Value::as_u64)
        .ok_or_else(|| "Retained recording manifest version is missing.".to_string())?;
    if version == 1 {
        let manifest: RetainedRecordingManifestV1 =
            serde_json::from_value(value).map_err(|error| error.to_string())?;
        let migrated = migrate_retained_recording_manifest_v1(directory, manifest)?;
        if let Err(error) = write_retained_recording_manifest_file(directory, &migrated) {
            eprintln!(
                "Failed to persist migrated retained recording manifest {}: {}",
                retained_manifest_path(directory).display(),
                error
            );
        }
        return Ok(migrated);
    }
    if version != RETAINED_RECORDING_MANIFEST_VERSION as u64 {
        return Err("Retained recording manifest version is unsupported.".to_string());
    }
    let manifest: RetainedRecordingManifest =
        serde_json::from_value(value).map_err(|error| error.to_string())?;
    Ok(manifest)
}

fn migrate_retained_recording_manifest_v1(
    directory: &Path,
    manifest: RetainedRecordingManifestV1,
) -> Result<RetainedRecordingManifest, String> {
    let mut segments = manifest
        .sources
        .iter()
        .map(|source| {
            let path = retained_source_path(directory, &source.file_name)?;
            let metadata = fs::metadata(&path).map_err(|error| error.to_string())?;
            if metadata.len() <= WAV_HEADER_BYTES {
                return Err(format!(
                    "Retained recording source {} was empty.",
                    source.source_id
                ));
            }
            Ok(RetainedRecordingSegment {
                source_id: source.source_id.clone(),
                sequence: 0,
                content_type: source.content_type.clone(),
                file_name: source.file_name.clone(),
                file_size: metadata.len(),
                checksum_sha256: sha256_file(&path)?,
                duration_millis: estimate_wav_duration_millis(metadata.len()),
                started_at: manifest.started_at.clone(),
                ended_at: manifest.stopped_at.clone(),
                status: RECORDING_SEGMENT_STATUS_SEALED.to_string(),
                source_s3_key: None,
                error_message: None,
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    segments.sort_by(|left, right| {
        (&left.source_id, left.sequence).cmp(&(&right.source_id, right.sequence))
    });
    let next = RetainedRecordingManifest {
        version: RETAINED_RECORDING_MANIFEST_VERSION,
        account_marker: None,
        recording_id: manifest.recording_id,
        started_at: manifest.started_at,
        stopped_at: manifest.stopped_at,
        retained_at: manifest.retained_at,
        title: manifest.title,
        tags: manifest.tags,
        upload_id: None,
        status: manifest.status,
        error_message: manifest.error_message,
        sources: manifest
            .sources
            .into_iter()
            .map(|source| RetainedRecordingSourceManifest {
                source_id: source.source_id,
                kind: source.kind,
                label: source.label,
            })
            .collect(),
        segments,
    };
    Ok(next)
}

fn interrupted_capture(manifest: &RetainedRecordingManifest) -> bool {
    manifest.status == RETAINED_RECORDING_STATUS_FAILED_UPLOAD
        && manifest.error_message.as_deref().is_some_and(|message| {
            message == UNFINISHED_CAPTURE
                || message.starts_with("Chronote Desktop stopped before the recording ended.")
        })
}

// Older manifests can contain URLs or local paths in raw transport errors.
fn retained_notice(manifest: &RetainedRecordingManifest) -> Option<String> {
    match manifest.status.as_str() {
        RETAINED_RECORDING_STATUS_PAUSED => Some(PAUSED_DRAFT_MESSAGE.into()),
        RETAINED_RECORDING_STATUS_UPLOADED_CLEANUP_FAILED => Some(CONFIRMED_UPLOAD.into()),
        _ if interrupted_capture(manifest) => Some(UNFINISHED_CAPTURE.into()),
        _ => None,
    }
}

// Only run with no active submission. A receipt moves every segment to submitted
// in the same manifest write. Before that point the original upload ID is reusable.
fn recover_interrupted_upload(manifest: &mut RetainedRecordingManifest) {
    let confirmed = !manifest.segments.is_empty()
        && manifest
            .segments
            .iter()
            .all(|segment| segment.status == RECORDING_SEGMENT_STATUS_SUBMITTED);
    if confirmed {
        manifest.status = RETAINED_RECORDING_STATUS_UPLOADED_CLEANUP_FAILED.into();
        manifest.error_message = Some(CONFIRMED_UPLOAD.into());
    } else {
        manifest.status = RETAINED_RECORDING_STATUS_FAILED_UPLOAD.into();
        manifest.error_message = None;
    }
}

#[cfg(test)]
fn repair_retained_recording_manifest(
    directory: &Path,
) -> Result<RetainedRecordingManifest, String> {
    repair_saved_files(directory, read_retained_recording_manifest(directory)?)
}

fn repair_saved_files(
    directory: &Path,
    mut manifest: RetainedRecordingManifest,
) -> Result<RetainedRecordingManifest, String> {
    let mut repaired = false;
    if manifest.status == RETAINED_RECORDING_STATUS_RECORDING {
        manifest.status = RETAINED_RECORDING_STATUS_FAILED_UPLOAD.to_string();
        manifest.stopped_at = now_iso();
        manifest.retained_at = manifest.stopped_at.clone();
        manifest.error_message = Some(UNFINISHED_CAPTURE.into());
        repaired = true;
    }
    for source in manifest.sources.clone() {
        let source_dir = directory.join("segments").join(&source.source_id);
        if !source_dir.exists() {
            continue;
        }
        for entry in fs::read_dir(source_dir).map_err(|error| error.to_string())? {
            let entry = entry.map_err(|error| error.to_string())?;
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("wav") {
                continue;
            }
            let file_name = relative_recording_file_name(directory, &path)?;
            if manifest
                .segments
                .iter()
                .any(|segment| segment.file_name == file_name)
            {
                continue;
            }
            let metadata = fs::metadata(&path).map_err(|error| error.to_string())?;
            if metadata.len() <= WAV_HEADER_BYTES {
                continue;
            }
            let sequence = sequence_from_segment_file(&path)?;
            let started_at = manifest.started_at.clone();
            let ended_at = manifest.stopped_at.clone();
            upsert_manifest_segment(
                &mut manifest,
                RetainedRecordingSegment {
                    source_id: source.source_id.clone(),
                    sequence,
                    content_type: "audio/wav".to_string(),
                    file_name,
                    file_size: metadata.len(),
                    checksum_sha256: sha256_file(&path)?,
                    duration_millis: estimate_wav_duration_millis(metadata.len()),
                    started_at,
                    ended_at,
                    status: RECORDING_SEGMENT_STATUS_SEALED.to_string(),
                    source_s3_key: None,
                    error_message: None,
                },
            );
            repaired = true;
        }
        if interrupted_capture(&manifest) {
            if let Some(segment) =
                recording_checkpoint::recover(directory, &source.source_id, &manifest)
            {
                upsert_manifest_segment(&mut manifest, segment);
                repaired = true;
            }
        }
    }
    if manifest.status == RETAINED_RECORDING_STATUS_PENDING_UPLOAD {
        recover_interrupted_upload(&mut manifest);
        repaired = true;
    }
    if repaired {
        write_retained_recording_manifest_file(directory, &manifest)?;
    }
    Ok(manifest)
}

fn summarize_retained_sources(
    manifest: &RetainedRecordingManifest,
) -> Vec<RetainedRecordingSource> {
    manifest
        .sources
        .iter()
        .map(|source| {
            let source_segments = manifest
                .segments
                .iter()
                .filter(|segment| segment.source_id == source.source_id)
                .collect::<Vec<_>>();
            RetainedRecordingSource {
                source_id: source.source_id.clone(),
                kind: source.kind.clone(),
                label: source.label.clone(),
                file_size: source_segments
                    .iter()
                    .map(|segment| segment.file_size)
                    .sum(),
                segment_count: source_segments.len(),
                uploaded_segment_count: source_segments
                    .iter()
                    .filter(|segment| {
                        matches!(
                            segment.status.as_str(),
                            RECORDING_SEGMENT_STATUS_UPLOADED | RECORDING_SEGMENT_STATUS_SUBMITTED
                        )
                    })
                    .count(),
            }
        })
        .collect()
}

fn sequence_from_segment_file(path: &Path) -> Result<u32, String> {
    let stem = path
        .file_stem()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "Recording segment file name could not be read.".to_string())?;
    stem.rsplit('-')
        .next()
        .ok_or_else(|| "Recording segment sequence could not be read.".to_string())?
        .parse::<u32>()
        .map_err(|error| error.to_string())
}

fn estimate_wav_duration_millis(file_size: u64) -> u64 {
    let payload_bytes = file_size.saturating_sub(WAV_HEADER_BYTES);
    let samples = payload_bytes / 4;
    ((samples.saturating_mul(1000)) / 48_000).max(1)
}

fn retained_source_path(directory: &Path, file_name: &str) -> Result<PathBuf, String> {
    let relative_path = Path::new(file_name);
    if relative_path.components().next().is_none()
        || relative_path
            .components()
            .any(|component| !matches!(component, std::path::Component::Normal(_)))
    {
        return Err("Retained recording source file name is invalid.".to_string());
    }
    Ok(directory.join(relative_path))
}

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn now_epoch_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn lock_error<T>(error: std::sync::PoisonError<T>) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    // Proves the keyring feature flag is still doing its job. An in-process
    // round trip would pass either way, because the fallback store keeps
    // passwords in memory for the life of the process, so this asks Windows
    // whether the credential actually exists. Without a platform store feature
    // the session is written nowhere and sign-in reports that it could not be
    // saved, which is how this was found.
    #[cfg(windows)]
    #[test]
    fn stored_sessions_reach_the_windows_credential_store() {
        let service = format!("Chronote Desktop Test {}", Uuid::new_v4());
        let entry = keyring::Entry::new(&service, KEYRING_ACCOUNT).unwrap();
        entry.set_password("chronote-session-probe").unwrap();

        // A fresh handle, because that is what persist_session does: it stores
        // through one Entry and reads back through another. The fallback store
        // keeps nothing between handles, which is why sign-in reported failure
        // rather than silently forgetting the session at restart.
        let reread = keyring::Entry::new(&service, KEYRING_ACCOUNT).unwrap();
        let stored = reread.get_password();

        let listed = std::process::Command::new("cmdkey")
            .arg("/list")
            .output()
            .expect("cmdkey should be available on Windows");
        let listed = String::from_utf8_lossy(&listed.stdout).into_owned();

        entry.delete_credential().unwrap();

        assert_eq!(stored.unwrap(), "chronote-session-probe");

        assert!(
            listed.contains(&service),
            "credential was not registered with Windows: {service}"
        );
    }

    #[test]
    fn stopping_leaves_room_for_the_segment_still_being_written() {
        // CHRONOTE_DESKTOP_SEGMENT_SECONDS takes any number of seconds, so the
        // cadence need not divide the cap. Non-divisors are where reserving a
        // single segment was not enough: at 61s it left two seconds of headroom
        // for a stop that takes longer than that.
        for segment_millis in [60_000_u64, 61_000, 10_000, 7_000, 90_000] {
            let mut sealed = 0_u64;
            let mut stopped_at = None;
            // Bounded so a predicate that never fires fails the test rather
            // than hanging it.
            for _ in 0..10_000 {
                sealed += segment_millis;
                if source_should_stop(sealed, segment_millis) {
                    stopped_at = Some(sealed);
                    break;
                }
            }
            let stopped_at = stopped_at
                .unwrap_or_else(|| panic!("never stopped at a {segment_millis}ms cadence"));

            // The segment in flight when the stop is announced still has to fit
            // under the cap, because anything over it is rejected and takes the
            // whole recording with it.
            assert!(
                stopped_at + segment_millis <= RECORDING_SOURCE_MAX_MILLIS,
                "{segment_millis}ms cadence overruns the cap: {stopped_at} + {segment_millis}"
            );
            // And it must not stop a whole segment early, which would throw
            // away recording time that fits.
            assert!(
                stopped_at + segment_millis * 2 > RECORDING_SOURCE_MAX_MILLIS,
                "{segment_millis}ms cadence stops a segment too early at {stopped_at}"
            );
        }
    }

    #[test]
    fn repair_retained_manifest_recovers_sealed_segments() {
        let directory = std::env::temp_dir().join(format!(
            "chronote-retained-recording-test-{}",
            Uuid::new_v4()
        ));
        let source_dir = directory.join("segments").join("owner_mic");
        fs::create_dir_all(&source_dir).unwrap();
        let segment_path = source_dir.join("owner_mic-000000.wav");
        fs::write(&segment_path, vec![0_u8; (WAV_HEADER_BYTES + 8) as usize]).unwrap();
        let manifest = RetainedRecordingManifest {
            version: RETAINED_RECORDING_MANIFEST_VERSION,
            account_marker: None,
            recording_id: recording_id_from_directory(&directory).unwrap(),
            started_at: "2026-06-15T00:00:00.000Z".to_string(),
            stopped_at: "2026-06-15T00:00:00.000Z".to_string(),
            retained_at: "2026-06-15T00:00:00.000Z".to_string(),
            title: Some("Planning".to_string()),
            tags: vec!["research".to_string()],
            upload_id: None,
            status: RETAINED_RECORDING_STATUS_RECORDING.to_string(),
            error_message: None,
            sources: vec![RetainedRecordingSourceManifest {
                source_id: "owner_mic".to_string(),
                kind: "owner_mic".to_string(),
                label: "Me".to_string(),
            }],
            segments: Vec::new(),
        };
        write_retained_recording_manifest_file(&directory, &manifest).unwrap();

        let repaired = repair_retained_recording_manifest(&directory).unwrap();
        let sources = summarize_retained_sources(&repaired);

        assert!(segment_path.exists());
        assert_eq!(repaired.status, RETAINED_RECORDING_STATUS_FAILED_UPLOAD);
        assert_eq!(repaired.segments.len(), 1);
        assert_eq!(repaired.segments[0].source_id, "owner_mic");
        assert_eq!(repaired.segments[0].sequence, 0);
        assert_eq!(repaired.segments[0].status, RECORDING_SEGMENT_STATUS_SEALED);
        assert_eq!(repaired.segments[0].file_size, WAV_HEADER_BYTES + 8);
        assert_eq!(sources[0].segment_count, 1);
        assert_eq!(sources[0].uploaded_segment_count, 0);

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn retained_v1_manifest_migrates_to_segment_manifest() {
        let directory = std::env::temp_dir().join(format!(
            "chronote-retained-recording-test-{}",
            Uuid::new_v4()
        ));
        fs::create_dir_all(&directory).unwrap();
        let source_path = directory.join("owner_mic.wav");
        fs::write(&source_path, vec![0_u8; (WAV_HEADER_BYTES + 8) as usize]).unwrap();
        fs::write(
            retained_manifest_path(&directory),
            serde_json::json!({
                "version": 1,
                "recordingId": recording_id_from_directory(&directory).unwrap(),
                "startedAt": "2026-06-15T00:00:00.000Z",
                "stoppedAt": "2026-06-15T00:01:00.000Z",
                "retainedAt": "2026-06-15T00:01:00.000Z",
                "title": "Planning",
                "tags": ["research"],
                "status": RETAINED_RECORDING_STATUS_FAILED_UPLOAD,
                "errorMessage": "upload failed",
                "sources": [{
                    "sourceId": "owner_mic",
                    "kind": "owner_mic",
                    "label": "Me",
                    "contentType": "audio/wav",
                    "fileName": "owner_mic.wav",
                    "fileSize": WAV_HEADER_BYTES + 8
                }]
            })
            .to_string(),
        )
        .unwrap();

        let manifest = read_retained_recording_manifest(&directory).unwrap();
        let persisted = read_retained_recording_manifest(&directory).unwrap();

        assert_eq!(manifest.version, RETAINED_RECORDING_MANIFEST_VERSION);
        assert_eq!(manifest.sources.len(), 1);
        assert_eq!(manifest.segments.len(), 1);
        assert_eq!(manifest.segments[0].source_id, "owner_mic");
        assert_eq!(manifest.segments[0].file_name, "owner_mic.wav");
        assert_eq!(manifest.segments[0].file_size, WAV_HEADER_BYTES + 8);
        assert_eq!(manifest.segments[0].status, RECORDING_SEGMENT_STATUS_SEALED);
        assert_eq!(persisted.version, RETAINED_RECORDING_MANIFEST_VERSION);

        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn retained_source_path_rejects_traversal() {
        let directory = std::env::temp_dir().join(format!(
            "chronote-retained-recording-test-{}",
            Uuid::new_v4()
        ));
        fs::create_dir_all(&directory).unwrap();

        let error = match retained_source_path(&directory, "../secret.wav") {
            Ok(_) => panic!("nested source file name should be rejected"),
            Err(error) => error,
        };

        assert!(error.contains("file name is invalid"));

        fs::remove_dir_all(directory).unwrap();
    }
}
