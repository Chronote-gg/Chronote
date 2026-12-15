use super::{
    current_session, lock_error, normalize_api_base_url, parse_api_response, AppState,
    RecordingStatus, RetainedRecordingManifest, RECORDING_SEGMENT_STATUS_FAILED,
    RECORDING_SEGMENT_STATUS_SUBMITTED, RECORDING_SEGMENT_STATUS_UPLOADED,
};
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;
use tauri::{Emitter, Manager, State};

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Permission {
    Playback,
    Edit,
    Ask,
    Chats,
    Sharing,
    Corrections,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Consent {
    user_id: String,
    permission: Permission,
}

impl Permission {
    fn scope(&self) -> &'static str {
        match self {
            Permission::Playback => "audio:read",
            Permission::Edit => "personal_meetings:write",
            Permission::Ask => "ask:write",
            Permission::Chats => "ask_shares:write",
            Permission::Sharing => "meeting_shares:write",
            Permission::Corrections => "notes_corrections:write",
        }
    }
    fn action_path(&self) -> Result<&'static str, String> {
        match self {
            Permission::Ask => Ok("ask"),
            Permission::Chats => Ok("chats"),
            Permission::Sharing => Ok("sharing"),
            Permission::Corrections => Ok("corrections"),
            _ => Err("invalid_request".into()),
        }
    }
}

impl Consent {
    pub fn scopes(
        &self,
        session: Option<&super::DesktopSession>,
        base: &str,
    ) -> Result<String, String> {
        let current = session
            .filter(|s| {
                s.api_base_url == base
                    && s.user.id == self.user_id
                    && s.user.scopes.iter().any(|scope| scope == "meetings:read")
            })
            .ok_or("Sign in to the same Chronote account before adding a permission.")?;
        let mut scopes = current.user.scopes.clone();
        if !scopes.iter().any(|scope| scope == self.permission.scope()) {
            scopes.push(self.permission.scope().into());
        }
        Ok(scopes.join(" "))
    }
    pub fn verify(
        &self,
        current: Option<&super::DesktopSession>,
        new: &super::DesktopSession,
    ) -> Result<(), String> {
        let requested = self.scopes(current, &new.api_base_url)?;
        if self.user_id != new.user.id
            || !requested
                .split_whitespace()
                .all(|required| new.user.scopes.iter().any(|scope| scope == required))
        {
            return Err("Approve the requested access for the same Chronote account.".into());
        }
        Ok(())
    }
}

enum RequestKind {
    Read,
    Edit,
    Action(Permission),
}

#[tauri::command]
pub async fn desktop_action(
    api_base_url: String,
    user_id: String,
    channel: Permission,
    request: Value,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    meeting_request(
        &api_base_url,
        &user_id,
        request,
        &state,
        RequestKind::Action(channel),
    )
    .await
}

#[tauri::command]
pub async fn read_desktop_meetings(
    api_base_url: String,
    user_id: String,
    query: Value,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    meeting_request(&api_base_url, &user_id, query, &state, RequestKind::Read).await
}

#[tauri::command]
pub async fn edit_personal_meeting(
    api_base_url: String,
    user_id: String,
    request: Value,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let _work = state.reserve_recording_work()?;
    if state.recording.lock().map_err(lock_error)?.is_some() {
        return Err("recording_active".into());
    }
    meeting_request(&api_base_url, &user_id, request, &state, RequestKind::Edit).await
}

async fn meeting_request(
    api_base_url: &str,
    user_id: &str,
    query: Value,
    state: &State<'_, AppState>,
    kind: RequestKind,
) -> Result<Value, String> {
    let base = normalize_api_base_url(api_base_url)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(match kind {
            RequestKind::Action(Permission::Corrections | Permission::Ask) => 125,
            _ => 32,
        }))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "temporarily_unavailable")?;
    let session = current_session(&base, state, &client, Some(user_id)).await?;
    let has = |required: &str| session.user.scopes.iter().any(|scope| scope == required);
    if !has("meetings:read") {
        return Err("insufficient_scope".into());
    }
    let path = match kind {
        RequestKind::Action(Permission::Chats) if !has("ask:write") => {
            return Err("insufficient_scope".into())
        }
        RequestKind::Action(permission) if has(permission.scope()) => permission.action_path()?,
        RequestKind::Action(_) => return Err("insufficient_scope".into()),
        RequestKind::Read => "meetings",
        RequestKind::Edit if has("personal_meetings:write") => "meetings/edit",
        RequestKind::Edit => return Err("insufficient_scope".into()),
    };
    let token = session.access_token;
    let response = client
        .post(format!("{base}/api/desktop/{path}"))
        .bearer_auth(token)
        .json(&query)
        .send()
        .await
        .map_err(|_| "temporarily_unavailable".to_string())?;
    if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err("rate_limited".into());
    }
    parse_api_response(response).await
}

pub(super) fn recording_status(state: &AppState) -> Result<RecordingStatus, String> {
    let Ok(_idle) = state.recording_work.try_read() else {
        return Ok(RecordingStatus {
            is_uploading: true,
            ..RecordingStatus::default()
        });
    };
    let active = state.recording.lock().map_err(lock_error)?;
    if let Some(recording) = active.as_ref() {
        let manifest = recording.manifest.lock().map_err(lock_error)?;
        return Ok(RecordingStatus {
            details: Some(super::RecordingDetails::from(&*manifest)),
            is_recording: true,
            started_at: Some(recording.started_at.clone()),
            mic_device_id: recording.mic_device_id.clone(),
            output_device_id: recording.output_device_id.clone(),
            ..RecordingStatus::default()
        });
    }
    Ok(RecordingStatus {
        last_upload: state.last_upload.lock().map_err(lock_error)?.clone(),
        media_file: super::media_import::summary(state)?,
        ..RecordingStatus::default()
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingProgress {
    started_at: String,
    sealed: usize,
    uploaded: usize,
    failed: usize,
}

impl From<&RetainedRecordingManifest> for RecordingProgress {
    fn from(manifest: &RetainedRecordingManifest) -> Self {
        let mut uploaded = 0;
        let mut failed = 0;
        for segment in &manifest.segments {
            match segment.status.as_str() {
                RECORDING_SEGMENT_STATUS_UPLOADED | RECORDING_SEGMENT_STATUS_SUBMITTED => {
                    uploaded += 1
                }
                RECORDING_SEGMENT_STATUS_FAILED => failed += 1,
                _ => {}
            }
        }
        Self {
            started_at: manifest.started_at.clone(),
            sealed: manifest.segments.len(),
            uploaded,
            failed,
        }
    }
}

#[tauri::command]
pub fn get_recording_progress(
    state: State<'_, AppState>,
) -> Result<Option<RecordingProgress>, String> {
    let manifest = state
        .recording
        .lock()
        .map_err(lock_error)?
        .as_ref()
        .map(|recording| recording.manifest.clone());
    manifest
        .map(|manifest| {
            let current = manifest.lock().map_err(lock_error)?;
            Ok(RecordingProgress::from(&*current))
        })
        .transpose()
}

// The recording is removed from state before final upload. The work guard
// stays held through that upload, including a saved recording retry.
fn protected_work(state: &AppState) -> bool {
    let Ok(_idle) = state.recording_work.try_write() else {
        return true;
    };
    !matches!(state.recording.try_lock(), Ok(recording) if recording.is_none())
}

pub fn guard_close(window: &tauri::Window, event: &tauri::WindowEvent) {
    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        if window.label() == "main" && protected_work(&window.state::<AppState>()) {
            api.prevent_close();
            let _ = window.emit("desktop-close-blocked", ());
        }
    }
}

pub struct WindowRestore {
    maximized: bool,
    size: tauri::PhysicalSize<u32>,
    position: tauri::PhysicalPosition<i32>,
}

fn resize_compact(
    window: &tauri::Window,
    saved: &mut Option<WindowRestore>,
    compact: bool,
) -> tauri::Result<()> {
    use tauri::LogicalSize;
    if compact && saved.is_none() {
        let maximized = window.is_maximized()?;
        if maximized {
            window.unmaximize()?;
        }
        *saved = Some(WindowRestore {
            maximized,
            size: window.inner_size()?,
            position: window.outer_position()?,
        });
        window.set_min_size(Some(LogicalSize::new(390., 420.)))?;
        window.set_size(LogicalSize::new(490., 560.))?;
    } else if !compact {
        if let Some(previous) = saved.as_ref() {
            window.set_always_on_top(false)?;
            if window.is_maximized()? {
                window.unmaximize()?;
            }
            window.set_min_size(Some(LogicalSize::new(720., 560.)))?;
            window.set_size(previous.size)?;
            window.set_position(previous.position)?;
            if previous.maximized {
                window.maximize()?;
            }
            *saved = None;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn set_compact_window(
    window: tauri::Window,
    state: State<'_, AppState>,
    compact: bool,
) -> Result<bool, String> {
    let mut saved = state.full_window.lock().map_err(lock_error)?;
    resize_compact(&window, &mut saved, compact).map_err(|e| e.to_string())?;
    Ok(compact && window.is_always_on_top().map_err(|e| e.to_string())?)
}

#[tauri::command]
pub fn pin_compact_window(
    window: tauri::Window,
    state: State<'_, AppState>,
    pinned: bool,
) -> Result<(), String> {
    let saved = state.full_window.lock().map_err(lock_error)?;
    if saved.is_none() {
        return Err("Open Compact first.".into());
    }
    window.set_always_on_top(pinned).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::UploadJob;

    #[test]
    fn reloading_a_submission_hides_its_manifest_and_restores_the_receipt() {
        let state = AppState::default();
        let submitting = state.recording_work.try_write().unwrap();
        assert!(recording_status(&state).unwrap().is_uploading);
        assert!(state.reserve_recording_work().is_err());
        assert!(protected_work(&state));
        let job = receipt("synthetic-id", "queued");
        state.remember_upload(Some(&job));
        assert!(recording_status(&state).unwrap().last_upload.is_none());
        drop(submitting);
        let restored = recording_status(&state).unwrap();
        assert!(!restored.is_uploading);
        assert_eq!(restored.last_upload.unwrap().upload_id, "synthetic-id");
        state.remember_upload(None);
        assert!(recording_status(&state).unwrap().last_upload.is_none());
    }

    #[test]
    fn collaboration_routes_and_consent_stay_separate() {
        for (permission, path, scope) in [
            (Permission::Ask, "ask", "ask:write"),
            (Permission::Chats, "chats", "ask_shares:write"),
            (Permission::Sharing, "sharing", "meeting_shares:write"),
            (
                Permission::Corrections,
                "corrections",
                "notes_corrections:write",
            ),
        ] {
            assert_eq!(permission.action_path().unwrap(), path);
            assert_eq!(permission.scope(), scope);
            assert!(!super::super::DESKTOP_SCOPES
                .split_whitespace()
                .any(|s| s == scope));
        }
        assert!(Permission::Playback.action_path().is_err());
        assert!(Permission::Edit.action_path().is_err());
    }

    fn receipt(id: &str, status: &str) -> UploadJob {
        serde_json::from_value(serde_json::json!({"uploadId": id, "status": status})).unwrap()
    }

    #[test]
    fn reload_keeps_the_finished_meeting_and_its_late_link() {
        let state = AppState::default();
        let processing = receipt("file", "processing");
        state.remember_upload(Some(&processing));
        let mut complete = receipt("file", "complete");
        state.refresh_upload("file", &complete);
        state.refresh_upload("file", &processing);
        let latest = || recording_status(&state).unwrap().last_upload.unwrap();
        assert_eq!(latest().status, "complete");
        complete.meeting_guild_id = Some("personal".into());
        complete.channel_id_timestamp = Some("recording".into());
        state.refresh_upload("file", &complete);
        state.refresh_upload("file", &receipt("file", "complete"));
        assert_eq!(latest().channel_id_timestamp.as_deref(), Some("recording"));
    }

    #[test]
    fn late_status_cannot_replace_a_new_submission_or_restore_a_cleared_receipt() {
        let state = AppState::default();
        state.remember_upload(Some(&receipt("new", "queued")));
        let old = receipt("old", "complete");
        state.refresh_upload("old", &old);
        state.refresh_upload("new", &old);
        state.refresh_upload("old", &receipt("new", "complete"));
        let latest = || recording_status(&state).unwrap().last_upload;
        assert_eq!(latest().unwrap().status, "queued");
        state.remember_upload(None);
        state.refresh_upload("old", &old);
        assert!(latest().is_none());
    }

    #[test]
    fn a_late_poll_does_not_restart_a_failed_or_paused_upload() {
        for status in ["failed", "paused"] {
            let state = AppState::default();
            state.remember_upload(Some(&receipt("current", "processing")));
            state.refresh_upload("current", &receipt("current", status));
            state.refresh_upload("current", &receipt("current", "queued"));
            let saved = recording_status(&state).unwrap().last_upload.unwrap();
            assert_eq!(saved.status, status);
        }
    }

    #[test]
    fn close_waits_for_the_last_upload_reservation() {
        let state = AppState::default();
        assert!(!protected_work(&state));
        let uploading = state.reserve_recording_work().unwrap();
        assert!(protected_work(&state));
        drop(uploading);
        assert!(!protected_work(&state));
    }
}
