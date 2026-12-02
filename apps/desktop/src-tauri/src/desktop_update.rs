use crate::{lock_error, AppState};
use std::time::Duration;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

const BUSY_MESSAGE: &str = "Finish recording or uploading before installing the update.";

#[tauri::command]
pub fn desktop_updates_enabled(app: AppHandle) -> bool {
    app.config().plugins.0.contains_key("updater")
}

async fn check(app: &AppHandle) -> Result<Option<Update>, String> {
    if !app.config().plugins.0.contains_key("updater") {
        return Ok(None);
    }
    app.updater_builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|error| error.to_string())?
        .check()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn check_desktop_update(app: AppHandle) -> Result<Option<String>, String> {
    Ok(check(&app).await?.map(|update| update.version))
}

#[tauri::command]
pub async fn install_desktop_update(
    app: AppHandle,
    version: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _install = state.reserve_update_install()?;
    let mut update = check(&app)
        .await?
        .filter(|update| update.version == version)
        .ok_or_else(|| {
            "This update is no longer available. Check for updates again.".to_string()
        })?;
    // The checked update inherits the manifest HTTP timeout. The download has its own deadline.
    update.timeout = None;
    let bytes = tokio::time::timeout(Duration::from_secs(180), update.download(|_, _| {}, || {}))
        .await
        .map_err(|_| "The update download timed out. Try again.".to_string())?
        .map_err(|error| error.to_string())?;

    // The download verified the signature. Confirm that the feed still offers
    // those exact bytes before passing control to the installer.
    let current = check(&app).await?.filter(|current| {
        current.version == update.version
            && current.download_url == update.download_url
            && current.signature == update.signature
    });
    if current.is_none() {
        return Err("This update is no longer available. Check for updates again.".to_string());
    }
    update.install(bytes).map_err(|error| error.to_string())
}

impl AppState {
    fn reserve_update_install(&self) -> Result<tokio::sync::RwLockWriteGuard<'_, ()>, String> {
        let install = self
            .recording_work
            .try_write()
            .map_err(|_| BUSY_MESSAGE.to_string())?;
        if self.recording.lock().map_err(lock_error)?.is_some() {
            return Err(BUSY_MESSAGE.to_string());
        }
        Ok(install)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recording_work_and_update_install_cannot_overlap() {
        let state = AppState::default();
        let work = state.reserve_recording_work().unwrap();
        assert!(state.reserve_update_install().is_err());
        drop(work);

        let install = state.reserve_update_install().unwrap();
        assert!(state.reserve_recording_work().is_err());
        assert!(state.reserve_update_install().is_err());
        drop(install);

        assert!(state.reserve_recording_work().is_ok());
    }
}
